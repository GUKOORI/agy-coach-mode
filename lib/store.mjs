import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';
import { resolveCoachConfig } from '../upstream/config.js';

export function defaultDataDir() {
  if (process.env.AGY_COACH_DATA_DIR) return process.env.AGY_COACH_DATA_DIR;
  if (process.env.PLUGIN_DATA) return process.env.PLUGIN_DATA;
  return path.join(os.homedir(), '.gemini', 'antigravity', 'plugin_data', 'agy-coach-mode');
}

export const DEFAULT_ALLOW_COMMANDS = [
  'git --version',
  'git status',
  'git config --global --list',
  'git log --oneline -5',
  'node -v',
  'npm -v',
  'python --version',
  'python3 --version',
];

const RETRYABLE_RENAME_CODES = new Set(['EPERM', 'EACCES', 'EBUSY']);
const SLEEP_BUFFER = new Int32Array(new SharedArrayBuffer(4));

function sleepSync(ms) {
  try {
    Atomics.wait(SLEEP_BUFFER, 0, 0, ms);
  } catch {
    const end = Date.now() + ms;
    while (Date.now() < end) { /* fallback spin */ }
  }
}

function sanitizeId(id) {
  const raw = String(id || 'default').trim();
  const clean = raw
    .replace(/[^a-zA-Z0-9._-]/g, '_')
    .replace(/^\.+/, '')
    .slice(0, 96);
  return clean || 'default';
}

function readJsonSafe(filePath, fallback) {
  try {
    if (!fs.existsSync(filePath)) return fallback;
    return JSON.parse(fs.readFileSync(filePath, 'utf8'));
  } catch {
    return fallback;
  }
}

function writeJsonAtomic(filePath, data) {
  fs.mkdirSync(path.dirname(filePath), { recursive: true });
  const payload = JSON.stringify(data, null, 2);
  const nonce = crypto.randomBytes(6).toString('hex');
  const tmp = `${filePath}.${process.pid}.${Date.now()}.${nonce}.tmp`;
  fs.writeFileSync(tmp, payload, 'utf8');

  let renamed = false;
  let lastErr = null;
  for (let attempt = 0; attempt < 5; attempt += 1) {
    try {
      fs.renameSync(tmp, filePath);
      renamed = true;
      break;
    } catch (err) {
      lastErr = err;
      if (!RETRYABLE_RENAME_CODES.has(err?.code)) break;
      sleepSync(2 * (attempt + 1));
    }
  }

  if (!renamed) {
    try {
      fs.writeFileSync(filePath, payload, 'utf8');
    } catch (fallbackErr) {
      try { fs.unlinkSync(tmp); } catch {}
      throw fallbackErr || lastErr;
    }
    try { fs.unlinkSync(tmp); } catch {}
  }
}

export class CoachStore {
  constructor(dataDir = defaultDataDir()) {
    this.dataDir = dataDir;
    this.sessionsDir = path.join(this.dataDir, 'sessions');
    this.attachmentsDir = path.join(this.dataDir, 'attachments');
    this.settingsFile = path.join(this.dataDir, 'settings.json');
    this.currentFile = path.join(this.dataDir, 'current_session.json');
    fs.mkdirSync(this.sessionsDir, { recursive: true });
    fs.mkdirSync(this.attachmentsDir, { recursive: true });
  }

  getSettings() {
    const raw = readJsonSafe(this.settingsFile, {});
    return {
      globalDisabled: Boolean(raw.globalDisabled ?? false),
      screenshotEnabled: Boolean(raw.screenshotEnabled ?? false),
      failureThreshold: Number.isInteger(raw.failureThreshold) ? raw.failureThreshold : 3,
      maxPlanSteps: Number.isInteger(raw.maxPlanSteps) ? raw.maxPlanSteps : 12,
      allowCommands: Array.isArray(raw.allowCommands) ? raw.allowCommands : [...DEFAULT_ALLOW_COMMANDS],
      notesDir: typeof raw.notesDir === 'string' && raw.notesDir.trim() ? raw.notesDir.trim() : '.coach/notes',
    };
  }

  updateSettings(patch = {}) {
    const cur = this.getSettings();
    const next = { ...cur };
    if (typeof patch.globalDisabled === 'boolean') next.globalDisabled = patch.globalDisabled;
    if (typeof patch.screenshotEnabled === 'boolean') next.screenshotEnabled = patch.screenshotEnabled;
    if (Number.isInteger(patch.failureThreshold) && patch.failureThreshold >= 1 && patch.failureThreshold <= 10) {
      next.failureThreshold = patch.failureThreshold;
    }
    if (Number.isInteger(patch.maxPlanSteps) && patch.maxPlanSteps >= 1 && patch.maxPlanSteps <= 50) {
      next.maxPlanSteps = patch.maxPlanSteps;
    }
    if (Array.isArray(patch.allowCommands)) {
      next.allowCommands = patch.allowCommands.map(String).filter(Boolean);
    }
    if (typeof patch.notesDir === 'string' && patch.notesDir.trim()) {
      next.notesDir = patch.notesDir.trim();
    }
    writeJsonAtomic(this.settingsFile, next);
    return next;
  }

  resolveUpstreamConfig(extra = {}) {
    const s = this.getSettings();
    return resolveCoachConfig({
      failureThreshold: s.failureThreshold,
      maxPlanSteps: s.maxPlanSteps,
      allowCommands: s.allowCommands,
      screenshotEnabled: s.screenshotEnabled,
      notesDir: s.notesDir,
      sameMachine: true,
      ...extra,
    });
  }

  touchCurrentSession(conversationId, cwd) {
    if (!conversationId) return;
    const prev = readJsonSafe(this.currentFile, {});
    writeJsonAtomic(this.currentFile, {
      conversationId: String(conversationId),
      cwd: cwd || prev.cwd || process.cwd(),
      updatedAt: new Date().toISOString(),
    });
  }

  getCurrentSessionMeta() {
    return readJsonSafe(this.currentFile, { conversationId: 'default', cwd: process.cwd() });
  }

  resolveSessionId(explicitId) {
    if (explicitId && String(explicitId).trim()) return String(explicitId).trim();
    const cur = this.getCurrentSessionMeta();
    return cur.conversationId || 'default';
  }

  sessionPath(sessionId) {
    return path.join(this.sessionsDir, `${sanitizeId(sessionId)}.json`);
  }

  loadSession(sessionId) {
    const id = this.resolveSessionId(sessionId);
    const p = this.sessionPath(id);
    const curMeta = this.getCurrentSessionMeta();
    const fallbackCwd = curMeta.conversationId === id && curMeta.cwd ? curMeta.cwd : process.cwd();
    const raw = readJsonSafe(p, null);
    if (!raw || typeof raw !== 'object') {
      return {
        id,
        enabled: false,
        cwd: fallbackCwd,
        createdAt: new Date().toISOString(),
        updatedAt: new Date().toISOString(),
        lastUserInputHash: '',
        events: [],
      };
    }
    return {
      id: raw.id || id,
      enabled: Boolean(raw.enabled),
      cwd: raw.cwd || fallbackCwd,
      createdAt: raw.createdAt || new Date().toISOString(),
      updatedAt: raw.updatedAt || new Date().toISOString(),
      lastUserInputHash: String(raw.lastUserInputHash || ''),
      events: Array.isArray(raw.events) ? raw.events : [],
    };
  }

  saveSession(sess) {
    const out = {
      ...sess,
      updatedAt: new Date().toISOString(),
    };
    writeJsonAtomic(this.sessionPath(out.id), out);
    return out;
  }

  isCoachActive(sessionId) {
    const settings = this.getSettings();
    if (settings.globalDisabled) return false;
    const sess = this.loadSession(sessionId);
    return Boolean(sess.enabled);
  }

  setSessionEnabled(sessionId, enabled, cwd) {
    const sess = this.loadSession(sessionId);
    sess.enabled = Boolean(enabled);
    if (cwd && String(cwd).trim()) sess.cwd = String(cwd).trim();
    return this.saveSession(sess);
  }

  resetSession(sessionId, { keepEnabled = false } = {}) {
    const sess = this.loadSession(sessionId);
    sess.events = [];
    sess.lastUserInputHash = '';
    sess.enabled = Boolean(keepEnabled);
    return this.saveSession(sess);
  }

  recordUserMessage(sessionId, text, mediaAttachments = []) {
    const sess = this.loadSession(sessionId);
    const body = String(text || '').trim();
    const mediaList = Array.isArray(mediaAttachments)
      ? mediaAttachments
      : (mediaAttachments ? [{ id: `user-media-${sess.events.length + 1}`, mediaType: 'image/png', bytes: 1 }] : []);
    const hasMedia = mediaList.length > 0;
    if (!body && !hasMedia) return sess;
    const mediaSig = mediaList.map((m) => m.id || '').join(',');
    const hash = crypto.createHash('sha1').update(`${sess.events.length}:${body}:${mediaSig}`).digest('hex');
    if (sess.lastUserInputHash === hash) return sess;
    const prevEvent = sess.events[sess.events.length - 1];
    if (
      prevEvent &&
      prevEvent.type === 'user/message' &&
      (prevEvent.data?.content?.find((b) => b.type === 'text')?.text || '') === body &&
      prevEvent.data?.content?.filter((b) => b.type === 'image').map((b) => b.attachment?.attachmentId).join(',') === mediaSig
    ) {
      return sess;
    }
    const seq = sess.events.length + 1;
    const content = [];
    if (body) content.push({ type: 'text', text: body });
    for (const m of mediaList) {
      content.push({
        type: 'image',
        attachment: {
          attachmentId: String(m.id || `user-media-${seq}`),
          mediaType: String(m.mediaType || 'image/png'),
          bytes: Number(m.bytes) || 1,
          width: Number(m.width) || 0,
          height: Number(m.height) || 0,
        },
      });
    }
    sess.events.push({
      seq,
      type: 'user/message',
      data: { source: { kind: 'user' }, content },
    });
    sess.lastUserInputHash = hash;
    return this.saveSession(sess);
  }

  appendToolExecution(sessionId, name, args, meta, { isError = false, error = undefined } = {}) {
    const sess = this.loadSession(sessionId);
    const callId = `call_${Date.now()}_${crypto.randomBytes(4).toString('hex')}`;
    const seq1 = sess.events.length + 1;
    const seq2 = seq1 + 1;
    sess.events.push({
      seq: seq1,
      type: 'tool/call',
      data: {
        callId,
        name,
        arguments: JSON.stringify(args ?? {}),
      },
    });
    const resultData = {
      message: {
        toolCallId: callId,
        isError: Boolean(isError),
      },
    };
    if (meta !== undefined) resultData.meta = meta;
    if (error !== undefined) resultData.error = String(error);
    sess.events.push({
      seq: seq2,
      type: 'tool/result',
      data: resultData,
    });
    return this.saveSession(sess);
  }

  listSessions() {
    try {
      const files = fs.readdirSync(this.sessionsDir).filter((f) => f.endsWith('.json'));
      return files
        .map((f) => readJsonSafe(path.join(this.sessionsDir, f), null))
        .filter((s) => s && typeof s === 'object' && typeof s.id === 'string')
        .sort((a, b) => String(b.updatedAt || '').localeCompare(String(a.updatedAt || '')));
    } catch {
      return [];
    }
  }
}
