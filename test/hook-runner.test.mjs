import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { CoachStore } from '../lib/store.mjs';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const HOOK_RUNNER = path.resolve(__dirname, '..', 'scripts', 'hook-runner.mjs');

function makeTempDir() {
  return fs.mkdtempSync(path.join(os.tmpdir(), 'agy-coach-hook-'));
}

function runHook(dataDir, stdinPayload) {
  const input = typeof stdinPayload === 'string' ? stdinPayload : JSON.stringify(stdinPayload);
  const res = spawnSync(process.execPath, [HOOK_RUNNER], {
    input,
    encoding: 'utf8',
    env: { ...process.env, AGY_COACH_DATA_DIR: dataDir },
    windowsHide: true,
    timeout: 8000,
  });
  assert.equal(res.status, 0, `hook-runner exited ${res.status}: ${res.stderr}`);
  return JSON.parse(res.stdout.trim());
}

test('hook-runner: SessionStart & inactive PreInvocation return empty object', () => {
  const dir = makeTempDir();
  try {
    const startOut = runHook(dir, {
      hookEventName: 'SessionStart',
      conversationId: 'conv-1',
      workspacePaths: [dir],
    });
    assert.deepEqual(startOut, {});

    const store = new CoachStore(dir);
    assert.equal(store.getCurrentSessionMeta().conversationId, 'conv-1');

    const preOut = runHook(dir, {
      hookEventName: 'PreInvocation',
      conversationId: 'conv-1',
      lastUserInput: '帮我写一段代码',
    });
    assert.deepEqual(preOut, {});
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('hook-runner: active PreInvocation injects <coach-mode-state> and records user message', () => {
  const dir = makeTempDir();
  try {
    const store = new CoachStore(dir);
    store.setSessionEnabled('conv-active', true, dir);

    const out = runHook(dir, {
      hookEventName: 'PreInvocation',
      conversationId: 'conv-active',
      workspacePaths: [dir],
      lastUserInput: '我想学 Git',
    });
    assert.ok(Array.isArray(out.injectSteps));
    const msg = out.injectSteps[0]?.systemMessage?.systemMessage || '';
    assert.match(msg, /<coach-mode-state>/);
    assert.match(msg, /<\/coach-mode-state>/);

    const sess = store.loadSession('conv-active');
    assert.equal(sess.events.length, 1);
    assert.equal(sess.events[0].type, 'user/message');
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('hook-runner: escape-hatch phrases physically disable coach mode before LLM runs', () => {
  const dir = makeTempDir();
  const phrases = ['/coach off', '关闭教练模式', '退出教练模式', '恢复正常模式'];
  try {
    const store = new CoachStore(dir);
    for (const phrase of phrases) {
      const cid = `conv-esc-${phrases.indexOf(phrase)}`;
      store.setSessionEnabled(cid, true, dir);
      assert.equal(store.isCoachActive(cid), true);

      const out = runHook(dir, {
        hookEventName: 'PreInvocation',
        conversationId: cid,
        lastUserInput: phrase,
      });
      const msg = out.injectSteps?.[0]?.systemMessage?.systemMessage || '';
      assert.match(msg, /<coach-mode-off>/, `phrase "${phrase}" should emit <coach-mode-off>`);
      assert.equal(store.isCoachActive(cid), false, `phrase "${phrase}" should physically disable coach mode`);
    }
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('hook-runner: PreToolUse blocks write tools when active and allows when off or globally killed', () => {
  const dir = makeTempDir();
  try {
    const store = new CoachStore(dir);
    const cid = 'conv-guard';
    store.setSessionEnabled(cid, true, dir);

    for (const toolName of ['write_file', 'edit_file', 'apply_patch', 'multi_edit']) {
      const denied = runHook(dir, {
        hookEventName: 'PreToolUse',
        conversationId: cid,
        cwd: dir,
        toolCall: { name: toolName, args: { Path: path.join(dir, 'a.txt') } },
      });
      assert.equal(denied.decision, 'deny', `${toolName} must be denied when coach mode active`);
      assert.match(denied.reason, /防代做守卫/);
    }

    // Non-write tool allowed
    const allowedSearch = runHook(dir, {
      hookEventName: 'PreToolUse',
      conversationId: cid,
      cwd: dir,
      toolCall: { name: 'grep_search', args: { Query: 'foo' } },
    });
    assert.equal(allowedSearch.decision, 'allow');

    // Note full-version read blocked, text-version read allowed
    const fullNote = runHook(dir, {
      hookEventName: 'PreToolUse',
      conversationId: cid,
      cwd: dir,
      toolCall: { name: 'read_file', args: { Path: path.join(dir, '.coach', 'notes', 'git.md') } },
    });
    assert.equal(fullNote.decision, 'deny');
    assert.match(fullNote.reason, /文字版/);

    const textNote = runHook(dir, {
      hookEventName: 'PreToolUse',
      conversationId: cid,
      cwd: dir,
      toolCall: { name: 'read_file', args: { Path: path.join(dir, '.coach', 'notes', 'git-text.md') } },
    });
    assert.equal(textNote.decision, 'allow');

    // Global kill switch unlocks write tools immediately
    store.updateSettings({ globalDisabled: true });
    const allowedKilled = runHook(dir, {
      hookEventName: 'PreToolUse',
      conversationId: cid,
      cwd: dir,
      toolCall: { name: 'write_file', args: { Path: path.join(dir, 'a.txt') } },
    });
    assert.equal(allowedKilled.decision, 'allow');

    // Session disabled unlocks write tools
    store.updateSettings({ globalDisabled: false });
    store.setSessionEnabled(cid, false, dir);
    const allowedOff = runHook(dir, {
      hookEventName: 'PreToolUse',
      conversationId: cid,
      cwd: dir,
      toolCall: { name: 'edit_file', args: { Path: path.join(dir, 'a.txt') } },
    });
    assert.equal(allowedOff.decision, 'allow');
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('hook-runner: handles malformed stdin JSON gracefully without crashing', () => {
  const dir = makeTempDir();
  try {
    const out = runHook(dir, '{not-valid-json');
    assert.deepEqual(out, {});
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
