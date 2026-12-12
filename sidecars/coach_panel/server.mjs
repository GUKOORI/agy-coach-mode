import fs from 'node:fs';
import path from 'node:path';
import http from 'node:http';
import { fileURLToPath } from 'node:url';
import { CoachStore } from '../../lib/store.mjs';
import { computeCoachState } from '../../lib/host-adapter.mjs';
import {
  checksFor,
  currentStep,
  effectiveSinceBack,
  phaseLabel,
  verificationsFor,
} from '../../upstream/core/machine.js';
import { openPause } from '../../upstream/core/pause.js';
import { progressStats } from '../../upstream/core/summary.js';
import { supportLevel } from '../../upstream/core/support.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const HTML_FILE = path.join(__dirname, 'index.html');
const SERVICE_VERSION = '1.1.0';
const MAX_BODY_BYTES = 64 * 1024;
const STARTED_AT = Date.now();

const store = new CoachStore();

function readHtml() {
  return fs.readFileSync(HTML_FILE, 'utf8');
}

function summarizeSession(sid) {
  const settings = store.getSettings();
  const { sess, state } = computeCoachState(store, sid);
  const cur = currentStep(state);
  const plan = Array.isArray(state.plan) ? state.plan : [];
  const stats = progressStats(state);
  const support = supportLevel(state);
  const activePause = openPause(state);

  const effectiveSkips = new Set(
    effectiveSinceBack(state, state.skips ?? []).map((sk) => sk.stepKey),
  );

  const sections = plan.map((sec, si) => {
    const rawSteps = Array.isArray(sec?.steps) ? sec.steps : [];
    const steps = rawSteps.map((step, ti) => {
      const key = `${si}:${ti}`;
      const stepVerifs = effectiveSinceBack(state, verificationsFor(state, key));
      const latestVerif = stepVerifs.length > 0 ? stepVerifs[stepVerifs.length - 1] : null;
      const stepChecks = effectiveSinceBack(state, checksFor(state, key));
      const isPassed = latestVerif?.verdict === '通过';
      const isSkipped = !isPassed && effectiveSkips.has(key);
      const isCurrent = state.phase !== 'COMPLETE' && si === state.sectionIndex && ti === state.stepIndex;

      let status = 'pending';
      if (isPassed) status = 'done';
      else if (isSkipped) status = 'skipped';
      else if (isCurrent) status = 'current';

      return {
        key,
        index: ti,
        goal: String(step?.goal || ''),
        standard: String(step?.standard || ''),
        evidence: String(step?.evidence || 'none'),
        status,
        failedAttempts: Number(step?.failedAttempts) || 0,
        checkCount: stepChecks.length,
        latestVerdict: latestVerif?.verdict || null,
      };
    });

    return {
      index: si,
      title: String(sec?.section || `板块 ${si + 1}`),
      steps,
    };
  });

  let currentVerification = null;
  if (cur) {
    const curChecks = effectiveSinceBack(state, checksFor(state, cur.key));
    const curVerifs = effectiveSinceBack(state, verificationsFor(state, cur.key));
    const latestCheck = curChecks.length > 0 ? curChecks[curChecks.length - 1] : null;
    const latestVerif = curVerifs.length > 0 ? curVerifs[curVerifs.length - 1] : null;
    currentVerification = {
      checkCount: curChecks.length,
      latestCheck: latestCheck
        ? {
            ok: Boolean(latestCheck.ok),
            kind: String(latestCheck.kind || ''),
            target: String(latestCheck.target || ''),
            detail: String(latestCheck.detail || '').slice(0, 180),
          }
        : null,
      latestVerdict: latestVerif
        ? {
            verdict: String(latestVerif.verdict || ''),
            reason: String(latestVerif.reason || '').slice(0, 180),
            evidenceRef: String(latestVerif.evidenceRef || ''),
          }
        : null,
    };
  }

  return {
    ok: true,
    version: SERVICE_VERSION,
    settings,
    active: !settings.globalDisabled && Boolean(sess.enabled),
    session: {
      id: sess.id,
      enabled: Boolean(sess.enabled),
      cwd: sess.cwd,
      updatedAt: sess.updatedAt,
      eventCount: sess.events.length,
    },
    state: {
      phase: state.phase,
      phaseLabel: phaseLabel(state.phase),
      paused: state.phase === 'PAUSED',
      pauseNote: activePause?.pause?.note || '',
      toolName: state.toolName || '',
      userLevel: state.userLevel || '',
      difficulty: state.difficulty || '',
      originalGoal: state.originalGoal || '',
      currentGoal: state.currentGoal || '',
      goalMode: state.goalMode || 'learn',
      sectionIndex: state.sectionIndex,
      stepIndex: state.stepIndex,
      totalSections: plan.length,
      totalSteps: stats?.total ?? 0,
      completedSteps: stats?.passed ?? 0,
      skippedSteps: stats?.skipped ?? 0,
      doneSteps: stats?.done ?? 0,
      remainingSteps: stats?.remaining ?? 0,
      failureCount: stats?.failed ?? 0,
      researchCount: stats?.research ?? 0,
      supportLevel: support.level,
      support: {
        level: support.level,
        name: support.name,
        guidance: support.guidance,
        reason: support.reason,
      },
      currentSection: cur?.section?.section || '',
      currentStep: cur?.step
        ? {
            key: cur.key,
            goal: cur.step.goal,
            action: cur.step.action || '',
            expected: cur.step.expected || '',
            standard: cur.step.standard,
            evidence: cur.step.evidence,
            check: cur.step.check || null,
            failedAttempts: Number(cur.step.failedAttempts) || 0,
          }
        : null,
      currentVerification,
      sections,
    },
    recentSessions: store.listSessions().slice(0, 12).map((s) => ({
      id: s.id,
      enabled: Boolean(s.enabled),
      cwd: s.cwd || '',
      updatedAt: s.updatedAt || '',
      eventCount: Array.isArray(s.events) ? s.events.length : 0,
    })),
  };
}

function handleHealth() {
  return {
    ok: true,
    status: 'healthy',
    service: 'agy-coach-mode',
    version: SERVICE_VERSION,
    uptimeMs: Date.now() - STARTED_AT,
  };
}

function handleGetState(query = {}) {
  const sid = store.resolveSessionId(query.session_id);
  return summarizeSession(sid);
}

function handleToggleSession(data = {}) {
  const sid = store.resolveSessionId(data.session_id);
  const enabled = Boolean(data.enabled);
  store.setSessionEnabled(sid, enabled, data.cwd);
  return summarizeSession(sid);
}

function handleGlobalKill(data = {}) {
  const globalDisabled = Boolean(data.globalDisabled);
  store.updateSettings({ globalDisabled });
  const sid = store.resolveSessionId(data.session_id);
  return summarizeSession(sid);
}

function handleSettings(data = {}) {
  store.updateSettings(data);
  const sid = store.resolveSessionId(data.session_id);
  return summarizeSession(sid);
}

function handleReset(data = {}) {
  const sid = store.resolveSessionId(data.session_id);
  store.resetSession(sid, { keepEnabled: Boolean(data.keepEnabled) });
  return summarizeSession(sid);
}

function handleSwitchSession(data = {}) {
  const sid = store.resolveSessionId(data.session_id);
  const sess = store.loadSession(sid);
  if (data.session_id && String(data.session_id).trim()) {
    store.touchCurrentSession(sess.id, sess.cwd);
  }
  return summarizeSession(sess.id);
}

function readJsonBody(req) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    let totalBytes = 0;
    let rejected = false;

    req.on('data', (chunk) => {
      if (rejected) return;
      totalBytes += chunk.length;
      if (totalBytes > MAX_BODY_BYTES) {
        rejected = true;
        const err = new Error('Payload too large');
        err.statusCode = 413;
        reject(err);
        req.resume();
        return;
      }
      chunks.push(chunk);
    });

    req.on('end', () => {
      if (rejected) return;
      const text = Buffer.concat(chunks).toString('utf8').trim();
      if (!text) {
        resolve({});
        return;
      }
      try {
        const parsed = JSON.parse(text);
        if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
          const err = new Error('Request body must be a JSON object');
          err.statusCode = 400;
          reject(err);
          return;
        }
        resolve(parsed);
      } catch {
        const err = new Error('Invalid JSON payload');
        err.statusCode = 400;
        reject(err);
      }
    });

    req.on('error', (err) => {
      if (rejected) return;
      rejected = true;
      err.statusCode = 400;
      reject(err);
    });
  });
}

let SidecarApp = null;
try {
  const sdk = await import('sidecar_sdk');
  SidecarApp = sdk.SidecarApp;
} catch {
  // Standalone fallback
}

const isSidecarEnv = Boolean(
  process.env.ANTIGRAVITY_LS_ADDRESS &&
  process.env.ANTIGRAVITY_CSRF_TOKEN &&
  process.env.ANTIGRAVITY_SIDECAR_WEB_PORT &&
  SidecarApp,
);

if (isSidecarEnv) {
  const app = new SidecarApp();
  app.page('/', () => readHtml());
  app.api('/api/health', handleHealth, 'GET');
  app.api('/api/state', handleGetState, 'GET');
  app.api('/api/toggle', handleToggleSession, 'POST');
  app.api('/api/global-kill', handleGlobalKill, 'POST');
  app.api('/api/settings', handleSettings, 'POST');
  app.api('/api/reset', handleReset, 'POST');
  app.api('/api/switch', handleSwitchSession, 'POST');
  await app.run();
  console.log('[agy-coach-mode sidecar] registered and running');
} else {
  const rawPort = process.env.PORT;
  const port = rawPort !== undefined && rawPort !== '' && Number.isFinite(Number(rawPort))
    ? Number(rawPort)
    : 8793;

  const server = http.createServer(async (req, res) => {
    const url = new URL(req.url || '/', 'http://127.0.0.1');
    const sendJson = (code, obj) => {
      if (res.writableEnded) return;
      res.writeHead(code, {
        'Content-Type': 'application/json; charset=utf-8',
        'Cache-Control': 'no-store',
        'X-Content-Type-Options': 'nosniff',
      });
      res.end(JSON.stringify(obj));
    };

    try {
      if (req.method === 'GET' && (url.pathname === '/' || url.pathname === '/index.html')) {
        res.writeHead(200, {
          'Content-Type': 'text/html; charset=utf-8',
          'Cache-Control': 'no-store',
          'X-Content-Type-Options': 'nosniff',
        });
        res.end(readHtml());
        return;
      }

      if (req.method === 'GET' && url.pathname === '/api/health') {
        sendJson(200, handleHealth());
        return;
      }

      if (req.method === 'GET' && url.pathname === '/api/state') {
        sendJson(200, handleGetState(Object.fromEntries(url.searchParams)));
        return;
      }

      if (req.method === 'POST') {
        const postRoutes = {
          '/api/toggle': handleToggleSession,
          '/api/global-kill': handleGlobalKill,
          '/api/settings': handleSettings,
          '/api/reset': handleReset,
          '/api/switch': handleSwitchSession,
        };
        const handler = postRoutes[url.pathname];
        if (!handler) {
          sendJson(404, { ok: false, error: 'Not found' });
          return;
        }
        const data = await readJsonBody(req);
        sendJson(200, handler(data));
        return;
      }

      sendJson(404, { ok: false, error: 'Not found' });
    } catch (err) {
      const code = Number.isInteger(err?.statusCode) ? err.statusCode : 500;
      sendJson(code, { ok: false, error: err?.message || 'Internal server error' });
    }
  });

  server.listen(port, '127.0.0.1', () => {
    const addr = server.address();
    const boundPort = typeof addr === 'object' && addr ? addr.port : port;
    console.log(`[agy-coach-mode sidecar] standalone listening at http://127.0.0.1:${boundPort}`);
  });

  const shutdown = () => {
    server.close(() => process.exit(0));
  };
  process.on('SIGINT', shutdown);
  process.on('SIGTERM', shutdown);
}
