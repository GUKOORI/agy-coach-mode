import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { CoachStore } from '../lib/store.mjs';
import {
  computeCoachState,
  createAttachmentsShim,
  createNodeFsShim,
  createNodeSubprocessShim,
  executeUpstreamCoachTool,
  listUpstreamToolSchemas,
  renderCoachStateBlock,
} from '../lib/host-adapter.mjs';

function makeTempDir(prefix) {
  return fs.mkdtempSync(path.join(os.tmpdir(), prefix));
}

test('host-adapter shims: fs, subprocess, and attachments work reliably', async () => {
  const dataDir = makeTempDir('agy-coach-shim-data-');
  const workDir = makeTempDir('agy-coach-shim-work-');
  try {
    const store = new CoachStore(dataDir);
    const fsShim = createNodeFsShim();
    const resolved = await fsShim.resolve('hello.txt', { cwd: workDir });
    assert.equal(resolved, path.join(workDir, 'hello.txt'));
    assert.equal(await fsShim.stat(resolved), undefined);

    await fsShim.writeText(resolved, 'coach-content', { createIfAbsent: true });
    await assert.rejects(() => fsShim.writeText(resolved, 'overwrite', { createIfAbsent: true }));
    assert.equal(await fsShim.readText(resolved), 'coach-content');

    const st = await fsShim.stat(resolved);
    assert.equal(st.type, 'file');
    assert.equal(st.size, 13);

    const entries = await fsShim.listDir(workDir);
    assert.ok(entries.some((e) => e.name === 'hello.txt' && e.type === 'file'));

    const sub = createNodeSubprocessShim();
    const handle = sub.spawn({
      argv: [process.execPath, '-e', 'console.log("ok-sub"); console.error("err-sub")'],
      cwd: workDir,
    });
    const outcome = await handle.done;
    assert.equal(outcome.exitCode, 0);
    assert.match(handle.collected.stdout.readFrom(0).text, /ok-sub/);
    assert.match(handle.collected.stderr.readFrom(0).text, /err-sub/);

    const att = createAttachmentsShim(store);
    const pngBytes = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
    const saved = await att.saveImage(pngBytes, { mediaType: 'image/png', width: 10, height: 10 });
    assert.ok(saved.attachmentId.startsWith('att_'));
    const loaded = await att.readImage({ attachmentId: saved.attachmentId });
    assert.deepEqual(loaded.data, pngBytes);

    await assert.rejects(() => att.readImage({ attachmentId: '../escape' }), /invalid attachmentId/);
  } finally {
    fs.rmSync(dataDir, { recursive: true, force: true });
    fs.rmSync(workDir, { recursive: true, force: true });
  }
});

test('host-adapter E2E coaching lifecycle: plan -> check -> verify -> advance -> back -> skip -> pause -> note', async () => {
  const dataDir = makeTempDir('agy-coach-e2e-data-');
  const workDir = makeTempDir('agy-coach-e2e-work-');
  try {
    const store = new CoachStore(dataDir);
    const sid = 'sess-e2e';
    store.setSessionEnabled(sid, true, workDir);

    const schemas = listUpstreamToolSchemas(store);
    assert.equal(schemas.length, 9);

    // 1. Submit a 2-step plan
    const planRes = await executeUpstreamCoachTool(store, sid, 'coach_plan', {
      toolName: 'Git',
      toolAvailable: 'yes',
      userLevel: '会基础',
      originalGoal: '创建 README 并完成提交练习',
      goalMode: 'learn',
      difficulty: '低',
      sections: [
        {
          section: '文件准备',
          steps: [
            {
              goal: '创建 hello.txt 文件',
              action: '在工作区根目录新建 hello.txt 并写入一行内容',
              expected: 'hello.txt 存在且非空',
              standard: '工作区根目录存在 hello.txt',
              evidence: 'file',
              check: { kind: 'path_exists', target: 'hello.txt' },
            },
            {
              goal: '确认文件内容包含关键字',
              action: '向 hello.txt 写入 hello coach',
              expected: '文件内容包含 hello coach',
              standard: 'read_file 看到 hello coach',
              evidence: 'file',
              check: { kind: 'read_file', target: 'hello.txt' },
            },
          ],
        },
      ],
    });
    assert.equal(planRes.value.accepted, true);
    assert.equal(planRes.value.totalSteps, 2);

    const rendered1 = renderCoachStateBlock(store, sid);
    assert.equal(rendered1.state.phase, 'WAIT_FEEDBACK');
    assert.match(rendered1.block, /创建 hello\.txt 文件/);

    // 2. User creates hello.txt, then coach_check + coach_verify + coach_advance
    fs.writeFileSync(path.join(workDir, 'hello.txt'), 'hello coach\n', 'utf8');
    const check1 = await executeUpstreamCoachTool(store, sid, 'coach_check', {
      kind: 'path_exists',
      target: 'hello.txt',
    });
    assert.equal(check1.value.ok, true);

    const verify1 = await executeUpstreamCoachTool(store, sid, 'coach_verify', {
      verdict: '通过',
      evidenceRef: 'hello.txt',
      reason: '文件已存在',
    });
    assert.equal(verify1.value.verdict, '通过');

    const adv1 = await executeUpstreamCoachTool(store, sid, 'coach_advance', {});
    assert.equal(adv1.value.phase, 'WAIT_FEEDBACK');
    assert.equal(computeCoachState(store, sid).state.stepIndex, 1);

    // 3. Test coach_back to step 0:0, then re-verify and advance again
    const backRes = await executeUpstreamCoachTool(store, sid, 'coach_back', {
      stepKey: '0:0',
      reason: '想重新核对第一步',
    });
    assert.equal(backRes.value.stepKey, '0:0');
    assert.equal(computeCoachState(store, sid).state.stepIndex, 0);

    // Prior verification invalidated; must re-check before verify
    await assert.rejects(
      () => executeUpstreamCoachTool(store, sid, 'coach_verify', {
        verdict: '通过',
        evidenceRef: 'hello.txt',
        reason: '旧证据不可复用',
      }),
      /重新 coach_check/,
    );

    await executeUpstreamCoachTool(store, sid, 'coach_check', {
      kind: 'path_exists',
      target: 'hello.txt',
    });
    await executeUpstreamCoachTool(store, sid, 'coach_verify', {
      verdict: '通过',
      evidenceRef: 'hello.txt',
      reason: '重新核查通过',
    });
    await executeUpstreamCoachTool(store, sid, 'coach_advance', {});
    assert.equal(computeCoachState(store, sid).state.stepIndex, 1);

    // 4. Test coach_pause & resume
    const pauseRes = await executeUpstreamCoachTool(store, sid, 'coach_pause', {
      action: 'pause',
      note: '喝口水再继续',
    });
    assert.equal(pauseRes.value.phase, 'PAUSED');
    assert.match(renderCoachStateBlock(store, sid).block, /喝口水再继续/);

    const resumeRes = await executeUpstreamCoachTool(store, sid, 'coach_pause', {
      action: 'resume',
    });
    assert.equal(resumeRes.value.phase, 'WAIT_FEEDBACK');

    // 5. Test coach_skip + coach_advance -> COMPLETE
    const skipRes = await executeUpstreamCoachTool(store, sid, 'coach_skip', {
      reason: '这一步已掌握，演示跳过',
    });
    assert.equal(skipRes.value.stepKey, '0:1');
    const adv2 = await executeUpstreamCoachTool(store, sid, 'coach_advance', {});
    assert.equal(adv2.value.phase, 'COMPLETE');

    // 6. Test coach_note preview -> user confirmation -> save
    const previewRes = await executeUpstreamCoachTool(store, sid, 'coach_note', {
      mode: 'preview',
      title: 'Git 基础练习记录',
      summary: '通过动手练习掌握了创建文件与核查流程。',
    });
    assert.equal(previewRes.value.mode, 'preview');

    store.recordUserMessage(sid, '确认保存这份学习记录');
    const saveRes = await executeUpstreamCoachTool(store, sid, 'coach_note', {
      mode: 'save',
      title: 'Git 基础练习记录',
      summary: '通过动手练习掌握了创建文件与核查流程。',
    });
    assert.equal(saveRes.value.mode, 'save');
    assert.ok(fs.existsSync(path.join(workDir, saveRes.value.path)));
    assert.ok(fs.existsSync(path.join(workDir, saveRes.value.textPath)));
  } finally {
    fs.rmSync(dataDir, { recursive: true, force: true });
    fs.rmSync(workDir, { recursive: true, force: true });
  }
});
