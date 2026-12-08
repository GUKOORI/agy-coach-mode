import fs from 'node:fs';
import path from 'node:path';
import http from 'node:http';
import { fileURLToPath } from 'node:url';
import { CoachStore } from '../../lib/store.mjs';
import { computeCoachState } from '../../lib/host-adapter.mjs';
import { currentStep, phaseLabel } from '../../upstream/core/machine.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const HTML_FILE = path.join(__dirname, 'index.html');
const store = new CoachStore();

function readHtml() {
  return fs.readFileSync(HTML_FILE, 'utf8');
}

function summarizeSession(sid) {
  const settings = store.getSettings();
  const { sess, state } = computeCoachState(store, sid);
  const cur = currentStep(state);
  const sections = Array.isArray(state.sections) ? state.sections : [];
  let totalSteps = 0;
  let completedSteps = 0;
  let skippedSteps = 0;
  for (let si = 0; si < sections.length; si += 1) {
    const steps = sections[si]?.steps || [];
    for (let ti = 0; ti < steps.length; ti += 1) {
      totalSteps += 1;
      const key = `${si}:${ti}`;
      if (state.skips?.some((sk) => sk.stepKey === key)) {
        skippedSteps += 1;
      } else if (
        state.phase === 'COMPLETE' ||
        si < state.sectionIndex ||
        (si === state.sectionIndex && ti < state.stepIndex)
      ) {
        completedSteps += 1;
      }
    }
  }

  return {
    ok: true,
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
      toolName: state.toolName || '',
      originalGoal: state.originalGoal || '',
      currentGoal: state.currentGoal || '',
      goalMode: state.goalMode || 'learn',
      sectionIndex: state.sectionIndex,
      stepIndex: state.stepIndex,
      totalSections: sections.length,
      totalSteps,
      completedSteps,
      skippedSteps,
      failureCount: state.failureCount || 0,
      supportLevel: state.supportLevel ?? null,
      currentSection: cur?.section?.section || '',
      currentStep: cur?.step
        ? {
            goal: cur.step.goal,
            standard: cur.step.standard,
            evidence: cur.step.evidence,
          }
        : null,
    },
    recentSessions: store.listSessions().slice(0, 8).map((s) => ({
      id: s.id,
      enabled: Boolean(s.enabled),
      cwd: s.cwd || '',
      updatedAt: s.updatedAt || '',
      eventCount: Array.isArray(s.events) ? s.events.length : 0,
    })),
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
  store.resetSession(sid, { keepEnabled: false });
  return summarizeSession(sid);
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
  SidecarApp
);

if (isSidecarEnv) {
  const app = new SidecarApp();
  app.page('/', () => readHtml());
  app.api('/api/state', handleGetState, 'GET');
  app.api('/api/toggle', handleToggleSession, 'POST');
  app.api('/api/global-kill', handleGlobalKill, 'POST');
  app.api('/api/settings', handleSettings, 'POST');
  app.api('/api/reset', handleReset, 'POST');
  await app.run();
  console.log('[agy-coach-mode sidecar] registered and running');
} else {
  const port = Number(process.env.PORT) || 8793;
  const server = http.createServer((req, res) => {
    const url = new URL(req.url || '/', `http://127.0.0.1:${port}`);
    const sendJson = (code, obj) => {
      res.writeHead(code, { 'Content-Type': 'application/json; charset=utf-8' });
      res.end(JSON.stringify(obj));
    };
    if (req.method === 'GET' && (url.pathname === '/' || url.pathname === '/index.html')) {
      res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
      res.end(readHtml());
      return;
    }
    if (req.method === 'GET' && url.pathname === '/api/state') {
      return sendJson(200, handleGetState(Object.fromEntries(url.searchParams)));
    }
    if (req.method === 'POST') {
      let body = '';
      req.on('data', (c) => { body += c; });
      req.on('end', () => {
        try {
          const data = JSON.parse(body || '{}');
          if (url.pathname === '/api/toggle') return sendJson(200, handleToggleSession(data));
          if (url.pathname === '/api/global-kill') return sendJson(200, handleGlobalKill(data));
          if (url.pathname === '/api/settings') return sendJson(200, handleSettings(data));
          if (url.pathname === '/api/reset') return sendJson(200, handleReset(data));
          sendJson(404, { error: 'Not found' });
        } catch (e) {
          sendJson(400, { error: e.message });
        }
      });
      return;
    }
    sendJson(404, { error: 'Not found' });
  });
  server.listen(port, '127.0.0.1', () => {
    console.log(`[agy-coach-mode sidecar] standalone listening at http://127.0.0.1:${port}`);
  });
}
