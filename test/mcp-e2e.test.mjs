import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import readline from 'node:readline';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const MCP_SERVER = path.resolve(__dirname, '..', 'mcp', 'server.mjs');

function makeTempDir(prefix) {
  return fs.mkdtempSync(path.join(os.tmpdir(), prefix));
}

function startMcpClient(dataDir) {
  const child = spawn(process.execPath, [MCP_SERVER], {
    env: { ...process.env, AGY_COACH_DATA_DIR: dataDir },
    stdio: ['pipe', 'pipe', 'pipe'],
    windowsHide: true,
  });

  const pending = new Map();
  const parseErrors = [];
  const rl = readline.createInterface({ input: child.stdout, terminal: false });

  rl.on('line', (line) => {
    const trimmed = line.trim();
    if (!trimmed) return;
    const msg = JSON.parse(trimmed);
    if (msg.id === null || msg.id === undefined) {
      parseErrors.push(msg);
      return;
    }
    const resolver = pending.get(msg.id);
    if (resolver) {
      pending.delete(msg.id);
      resolver(msg);
    }
  });

  let nextId = 1;
  function request(method, params) {
    const id = nextId++;
    const payload = { jsonrpc: '2.0', id, method };
    if (params !== undefined) payload.params = params;
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        pending.delete(id);
        reject(new Error(`Timeout waiting for ${method} (id=${id})`));
      }, 6000);
      pending.set(id, (msg) => {
        clearTimeout(timer);
        resolve(msg);
      });
      child.stdin.write(`${JSON.stringify(payload)}\n`);
    });
  }

  function notify(method, params) {
    const payload = { jsonrpc: '2.0', method };
    if (params !== undefined) payload.params = params;
    child.stdin.write(`${JSON.stringify(payload)}\n`);
  }

  function sendRaw(text) {
    child.stdin.write(`${text}\n`);
  }

  function close() {
    return new Promise((resolve) => {
      const timer = setTimeout(() => {
        try { child.kill(); } catch {}
        resolve({ code: null, timedOut: true });
      }, 3000);
      child.once('exit', (code) => {
        clearTimeout(timer);
        rl.close();
        resolve({ code, timedOut: false });
      });
      child.stdin.end();
    });
  }

  return { child, request, notify, sendRaw, close, parseErrors };
}

test('mcp/server.mjs E2E: initialize, ping, tools/list, toggle, full coaching flow, errors & clean EOF exit', async () => {
  const dataDir = makeTempDir('agy-coach-mcp-data-');
  const workDir = makeTempDir('agy-coach-mcp-work-');
  const client = startMcpClient(dataDir);

  try {
    // 1. initialize + notifications/initialized + ping
    const init = await client.request('initialize', {
      protocolVersion: '2024-11-05',
      capabilities: {},
      clientInfo: { name: 'test-client', version: '1.0.0' },
    });
    assert.equal(init.result.protocolVersion, '2024-11-05');
    assert.equal(init.result.serverInfo.name, 'agy-coach-mode');
    assert.equal(init.result.serverInfo.version, '1.1.0');

    client.notify('notifications/initialized', {});
    const pong = await client.request('ping');
    assert.deepEqual(pong.result, {});

    // 2. tools/list returns all 10 tools
    const list = await client.request('tools/list');
    assert.equal(list.result.tools.length, 10);
    const names = new Set(list.result.tools.map((t) => t.name));
    for (const expected of [
      'coach_mode_toggle',
      'coach_plan',
      'coach_check',
      'coach_verify',
      'coach_advance',
      'coach_skip',
      'coach_research',
      'coach_back',
      'coach_pause',
      'coach_note',
    ]) {
      assert.ok(names.has(expected), `missing tool ${expected}`);
    }

    // 3. coach_mode_toggle status / blocked call while OFF / invalid action
    const sid = 'mcp-session-1';
    const statusOff = await client.request('tools/call', {
      name: 'coach_mode_toggle',
      arguments: { action: 'status', session_id: sid },
    });
    assert.match(statusOff.result.content[0].text, /正常模式/);

    const blockedPlan = await client.request('tools/call', {
      name: 'coach_plan',
      arguments: { session_id: sid, toolName: 'Git', toolAvailable: 'yes', originalGoal: 'test' },
    });
    assert.equal(blockedPlan.result.isError, true);

    const invalidAction = await client.request('tools/call', {
      name: 'coach_mode_toggle',
      arguments: { action: 'bogus', session_id: sid },
    });
    assert.equal(invalidAction.result.isError, true);

    // 4. Turn ON -> coach_plan -> coach_check -> coach_verify -> coach_advance
    const turnedOn = await client.request('tools/call', {
      name: 'coach_mode_toggle',
      arguments: { action: 'on', session_id: sid, cwd: workDir },
    });
    assert.notEqual(turnedOn.result.isError, true);
    assert.match(turnedOn.result.content[0].text, /教练模式已开启/);

    const plan = await client.request('tools/call', {
      name: 'coach_plan',
      arguments: {
        session_id: sid,
        toolName: 'Git',
        toolAvailable: 'yes',
        userLevel: '从未用过',
        originalGoal: '新建一个测试文件并核查',
        goalMode: 'learn',
        difficulty: '低',
        sections: [
          {
            section: '起步',
            steps: [
              {
                goal: '创建 demo.txt',
                action: '在工作区创建 demo.txt',
                expected: '文件存在',
                standard: 'path_exists 返回存在',
                evidence: 'file',
                check: { kind: 'path_exists', target: 'demo.txt' },
              },
            ],
          },
        ],
      },
    });
    assert.notEqual(plan.result.isError, true);

    // Trying to verify before check should return isError: true
    const badVerify = await client.request('tools/call', {
      name: 'coach_verify',
      arguments: { session_id: sid, verdict: '通过', reason: '未取证直接判通过' },
    });
    assert.equal(badVerify.result.isError, true);

    fs.writeFileSync(path.join(workDir, 'demo.txt'), 'ok', 'utf8');
    const check = await client.request('tools/call', {
      name: 'coach_check',
      arguments: { session_id: sid, kind: 'path_exists', target: 'demo.txt' },
    });
    assert.notEqual(check.result.isError, true);

    const verify = await client.request('tools/call', {
      name: 'coach_verify',
      arguments: { session_id: sid, verdict: '通过', evidenceRef: 'demo.txt', reason: '已存在' },
    });
    assert.notEqual(verify.result.isError, true);

    const advance = await client.request('tools/call', {
      name: 'coach_advance',
      arguments: { session_id: sid },
    });
    assert.notEqual(advance.result.isError, true);
    assert.match(advance.result.content[0].text, /完成/);

    // 5. Turn OFF & Reset
    const offRes = await client.request('tools/call', {
      name: 'coach_mode_toggle',
      arguments: { action: 'off', session_id: sid },
    });
    assert.match(offRes.result.content[0].text, /已关闭/);

    const resetRes = await client.request('tools/call', {
      name: 'coach_mode_toggle',
      arguments: { action: 'reset', session_id: sid },
    });
    assert.match(resetRes.result.content[0].text, /已清空/);

    // 6. Unknown method (-32601) & malformed JSON (-32700)
    const unknownMethod = await client.request('nonexistent/method');
    assert.equal(unknownMethod.error.code, -32601);

    client.sendRaw('{broken-json');
    // Wait briefly by issuing a ping right after (serialized in server queue)
    const pong2 = await client.request('ping');
    assert.deepEqual(pong2.result, {});
    assert.ok(client.parseErrors.some((e) => e.error?.code === -32700));

    // 7. Clean EOF exit
    const exitInfo = await client.close();
    assert.equal(exitInfo.timedOut, false);
    assert.equal(exitInfo.code, 0);
  } finally {
    try { client.child.kill(); } catch {}
    fs.rmSync(dataDir, { recursive: true, force: true });
    fs.rmSync(workDir, { recursive: true, force: true });
  }
});
