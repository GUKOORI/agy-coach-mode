import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { CoachStore } from '../lib/store.mjs';
import { executeUpstreamCoachTool } from '../lib/host-adapter.mjs';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const SIDECAR_SERVER = path.resolve(__dirname, '..', 'sidecars', 'coach_panel', 'server.mjs');

function makeTempDir(prefix) {
  return fs.mkdtempSync(path.join(os.tmpdir(), prefix));
}

function startSidecar(dataDir) {
  return new Promise((resolve, reject) => {
    const child = spawn(process.execPath, [SIDECAR_SERVER], {
      env: {
        ...process.env,
        PORT: '0',
        AGY_COACH_DATA_DIR: dataDir,
        ANTIGRAVITY_LS_ADDRESS: '',
        ANTIGRAVITY_CSRF_TOKEN: '',
        ANTIGRAVITY_SIDECAR_WEB_PORT: '',
      },
      stdio: ['ignore', 'pipe', 'pipe'],
      windowsHide: true,
    });

    let stdout = '';
    let stderr = '';
    const timer = setTimeout(() => {
      try { child.kill(); } catch {}
      reject(new Error(`Sidecar failed to start in time. stdout=${stdout} stderr=${stderr}`));
    }, 6000);

    child.stdout.on('data', (chunk) => {
      stdout += chunk.toString('utf8');
      const m = stdout.match(/http:\/\/127\.0\.0\.1:(\d+)/);
      if (m) {
        clearTimeout(timer);
        resolve({ child, baseUrl: `http://127.0.0.1:${m[1]}` });
      }
    });

    child.stderr.on('data', (chunk) => {
      stderr += chunk.toString('utf8');
    });

    child.once('exit', (code) => {
      clearTimeout(timer);
      reject(new Error(`Sidecar exited prematurely with code ${code}. stderr=${stderr}`));
    });
  });
}

function stopChild(child) {
  return new Promise((resolve) => {
    if (!child || child.exitCode !== null) {
      resolve();
      return;
    }
    const timer = setTimeout(() => {
      try { child.kill('SIGKILL'); } catch {}
      resolve();
    }, 2000);
    child.once('exit', () => {
      clearTimeout(timer);
      resolve();
    });
    try { child.kill(); } catch {}
  });
}

test('sidecar coach_panel E2E: HTML, health, state, plan progress, toggle, global-kill, reset & error handling', async () => {
  const dataDir = makeTempDir('agy-coach-sidecar-data-');
  const workDir = makeTempDir('agy-coach-sidecar-work-');
  const { child, baseUrl } = await startSidecar(dataDir);

  try {
    // 1. GET / returns HTML with no-store
    const htmlRes = await fetch(`${baseUrl}/`);
    assert.equal(htmlRes.status, 200);
    assert.match(htmlRes.headers.get('content-type') || '', /text\/html/);
    assert.equal(htmlRes.headers.get('cache-control'), 'no-store');
    const html = await htmlRes.text();
    assert.match(html, /教练模式 · Coach Mode/);

    // 2. GET /api/health
    const healthRes = await fetch(`${baseUrl}/api/health`);
    assert.equal(healthRes.status, 200);
    assert.equal(healthRes.headers.get('cache-control'), 'no-store');
    const health = await healthRes.json();
    assert.equal(health.ok, true);
    assert.equal(health.status, 'healthy');
    assert.equal(health.version, '1.1.0');

    // 3. GET /api/state initial
    const initStateRes = await fetch(`${baseUrl}/api/state?session_id=panel-s1`);
    assert.equal(initStateRes.status, 200);
    assert.equal(initStateRes.headers.get('cache-control'), 'no-store');
    const initState = await initStateRes.json();
    assert.equal(initState.ok, true);
    assert.equal(initState.active, false);
    assert.equal(initState.session.id, 'panel-s1');

    // 4. POST /api/toggle ON
    const onRes = await fetch(`${baseUrl}/api/toggle`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ session_id: 'panel-s1', enabled: true, cwd: workDir }),
    });
    assert.equal(onRes.status, 200);
    const onData = await onRes.json();
    assert.equal(onData.active, true);
    assert.equal(onData.session.enabled, true);

    // 5. Populate a 2-step plan via store + host-adapter and verify accurate state summary!
    const store = new CoachStore(dataDir);
    await executeUpstreamCoachTool(store, 'panel-s1', 'coach_plan', {
      toolName: 'Docker',
      toolAvailable: 'yes',
      userLevel: '从未用过',
      originalGoal: '跑起第一个容器',
      goalMode: 'learn',
      difficulty: '中',
      sections: [
        {
          section: '环境核对',
          steps: [
            {
              goal: '检查 Dockerfile 存在',
              action: '新建 Dockerfile',
              expected: '文件存在',
              standard: '存在 Dockerfile',
              evidence: 'file',
              check: { kind: 'path_exists', target: 'Dockerfile' },
            },
            {
              goal: '阅读 Dockerfile 内容',
              action: '写入 FROM alpine',
              expected: '含 FROM alpine',
              standard: '读取内容包含 FROM alpine',
              evidence: 'file',
              check: { kind: 'read_file', target: 'Dockerfile' },
            },
          ],
        },
      ],
    });

    const planState = await (await fetch(`${baseUrl}/api/state?session_id=panel-s1`)).json();
    assert.equal(planState.state.toolName, 'Docker');
    assert.equal(planState.state.totalSteps, 2);
    assert.equal(planState.state.completedSteps, 0);
    assert.equal(planState.state.supportLevel, 3);
    assert.equal(planState.state.sections.length, 1);
    assert.equal(planState.state.sections[0].steps[0].status, 'current');
    assert.equal(planState.state.sections[0].steps[1].status, 'pending');

    // 6. POST /api/global-kill ON -> active becomes false, then release -> active true
    const killOn = await (await fetch(`${baseUrl}/api/global-kill`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ session_id: 'panel-s1', globalDisabled: true }),
    })).json();
    assert.equal(killOn.settings.globalDisabled, true);
    assert.equal(killOn.active, false);

    const killOff = await (await fetch(`${baseUrl}/api/global-kill`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ session_id: 'panel-s1', globalDisabled: false }),
    })).json();
    assert.equal(killOff.settings.globalDisabled, false);
    assert.equal(killOff.active, true);

    // 7. POST /api/settings toggles screenshotEnabled
    const shotOn = await (await fetch(`${baseUrl}/api/settings`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ session_id: 'panel-s1', screenshotEnabled: true }),
    })).json();
    assert.equal(shotOn.settings.screenshotEnabled, true);

    // 8. POST /api/switch & POST /api/reset
    const switched = await (await fetch(`${baseUrl}/api/switch`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ session_id: 'panel-s1' }),
    })).json();
    assert.equal(switched.session.id, 'panel-s1');

    const reset = await (await fetch(`${baseUrl}/api/reset`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ session_id: 'panel-s1' }),
    })).json();
    assert.equal(reset.session.enabled, false);
    assert.equal(reset.session.eventCount, 0);
    assert.equal(reset.state.totalSteps, 0);

    // 9. Error handling: invalid JSON -> 400, oversized body -> 413, unknown route -> 404
    const badJson = await fetch(`${baseUrl}/api/toggle`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: '{invalid-json',
    });
    assert.equal(badJson.status, 400);

    const hugeBody = await fetch(`${baseUrl}/api/toggle`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ pad: 'x'.repeat(70 * 1024) }),
    });
    assert.equal(hugeBody.status, 413);

    const notFoundGet = await fetch(`${baseUrl}/api/does-not-exist`);
    assert.equal(notFoundGet.status, 404);

    const notFoundPost = await fetch(`${baseUrl}/api/does-not-exist`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: '{}',
    });
    assert.equal(notFoundPost.status, 404);
  } finally {
    await stopChild(child);
    fs.rmSync(dataDir, { recursive: true, force: true });
    fs.rmSync(workDir, { recursive: true, force: true });
  }
});
