import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { CoachStore, DEFAULT_ALLOW_COMMANDS } from '../lib/store.mjs';

function makeTempDir() {
  return fs.mkdtempSync(path.join(os.tmpdir(), 'agy-coach-store-'));
}

test('CoachStore: default settings & per-session enable/disable/reset', () => {
  const dir = makeTempDir();
  try {
    const store = new CoachStore(dir);
    const settings = store.getSettings();
    assert.equal(settings.globalDisabled, false);
    assert.equal(settings.screenshotEnabled, false);
    assert.equal(settings.failureThreshold, 3);
    assert.equal(settings.maxPlanSteps, 12);
    assert.deepEqual(settings.allowCommands, DEFAULT_ALLOW_COMMANDS);

    assert.equal(store.isCoachActive('sess-1'), false);

    const enabled = store.setSessionEnabled('sess-1', true, dir);
    assert.equal(enabled.enabled, true);
    assert.equal(enabled.cwd, dir);
    assert.equal(store.isCoachActive('sess-1'), true);

    store.recordUserMessage('sess-1', 'hello coach');
    store.appendToolExecution('sess-1', 'coach_plan', { toolName: 'Git' }, { coachTool: 'coach_plan' });
    const reloaded = store.loadSession('sess-1');
    assert.equal(reloaded.events.length, 3);

    const resetOff = store.resetSession('sess-1', { keepEnabled: false });
    assert.equal(resetOff.enabled, false);
    assert.equal(resetOff.events.length, 0);
    assert.equal(store.isCoachActive('sess-1'), false);

    store.setSessionEnabled('sess-1', true);
    store.recordUserMessage('sess-1', 'again');
    const resetKeep = store.resetSession('sess-1', { keepEnabled: true });
    assert.equal(resetKeep.enabled, true);
    assert.equal(resetKeep.events.length, 0);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('CoachStore: global kill switch overrides active sessions', () => {
  const dir = makeTempDir();
  try {
    const store = new CoachStore(dir);
    store.setSessionEnabled('sess-kill', true);
    assert.equal(store.isCoachActive('sess-kill'), true);

    store.updateSettings({ globalDisabled: true });
    assert.equal(store.isCoachActive('sess-kill'), false);

    store.updateSettings({ globalDisabled: false });
    assert.equal(store.isCoachActive('sess-kill'), true);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('CoachStore: recordUserMessage deduplicates consecutive identical inputs & supports image attachments', () => {
  const dir = makeTempDir();
  try {
    const store = new CoachStore(dir);
    store.recordUserMessage('sess-msg', 'step done');
    store.recordUserMessage('sess-msg', 'step done');
    assert.equal(store.loadSession('sess-msg').events.length, 1);

    store.recordUserMessage('sess-msg', '', [{ id: 'shot1.png', mediaType: 'image/png', bytes: 1234 }]);
    const sess = store.loadSession('sess-msg');
    assert.equal(sess.events.length, 2);
    assert.equal(sess.events[1].data.content[0].type, 'image');
    assert.equal(sess.events[1].data.content[0].attachment.attachmentId, 'shot1.png');
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('CoachStore: atomic writes leave no leftover .tmp files and survive rapid writes', () => {
  const dir = makeTempDir();
  try {
    const store = new CoachStore(dir);
    for (let i = 0; i < 20; i += 1) {
      store.recordUserMessage('sess-atomic', `msg-${i}`);
      store.updateSettings({ failureThreshold: (i % 5) + 1 });
    }
    const sess = store.loadSession('sess-atomic');
    assert.equal(sess.events.length, 20);

    const rootFiles = fs.readdirSync(dir);
    const sessionFiles = fs.readdirSync(store.sessionsDir);
    assert.equal(rootFiles.some((f) => f.endsWith('.tmp')), false);
    assert.equal(sessionFiles.some((f) => f.endsWith('.tmp')), false);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('CoachStore: sanitizeId prevents path traversal and lists multiple sessions', () => {
  const dir = makeTempDir();
  try {
    const store = new CoachStore(dir);
    const p1 = store.sessionPath('../../etc/passwd');
    assert.equal(path.dirname(p1), store.sessionsDir);
    const p2 = store.sessionPath('..');
    assert.equal(path.dirname(p2), store.sessionsDir);
    assert.equal(path.basename(p2), 'default.json');

    store.setSessionEnabled('alpha', true);
    store.setSessionEnabled('beta', false);
    const list = store.listSessions();
    assert.equal(list.length, 2);
    assert.deepEqual(new Set(list.map((s) => s.id)), new Set(['alpha', 'beta']));
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
