import fs from 'node:fs';
import fsp from 'node:fs/promises';
import path from 'node:path';
import crypto from 'node:crypto';
import { spawn as cpSpawn } from 'node:child_process';

import { createProjection } from '../upstream/projection.js';
import { renderStateBlock } from '../upstream/core/render.js';
import { createPlanTool } from '../upstream/tools/coach-plan.js';
import { createCheckTool } from '../upstream/tools/coach-check.js';
import { createVerifyTool } from '../upstream/tools/coach-verify.js';
import { createAdvanceTool } from '../upstream/tools/coach-advance.js';
import { createSkipTool } from '../upstream/tools/coach-skip.js';
import { createResearchTool } from '../upstream/tools/coach-research.js';
import { createBackTool } from '../upstream/tools/coach-back.js';
import { createPauseTool } from '../upstream/tools/coach-pause.js';
import { createNoteTool } from '../upstream/tools/coach-note.js';

const TOOL_FACTORIES = [
  ['coach_plan', createPlanTool],
  ['coach_check', createCheckTool],
  ['coach_verify', createVerifyTool],
  ['coach_advance', createAdvanceTool],
  ['coach_skip', createSkipTool],
  ['coach_research', createResearchTool],
  ['coach_back', createBackTool],
  ['coach_pause', createPauseTool],
  ['coach_note', createNoteTool],
];

function createNodeFsShim() {
  return {
    async resolve(target, opts = {}) {
      const base = opts.cwd || process.cwd();
      return path.resolve(base, String(target || ''));
    },
    async stat(resolved) {
      try {
        const st = await fsp.stat(resolved);
        return {
          type: st.isDirectory() ? 'directory' : st.isFile() ? 'file' : 'other',
          size: st.size,
        };
      } catch {
        return undefined;
      }
    },
    async listDir(resolved) {
      const entries = await fsp.readdir(resolved, { withFileTypes: true });
      return entries.map((e) => ({
        name: e.name,
        type: e.isDirectory() ? 'directory' : e.isFile() ? 'file' : 'other',
      }));
    },
    async readText(resolved) {
      return await fsp.readFile(resolved, 'utf8');
    },
    async writeText(resolved, content, opts = {}) {
      await fsp.mkdir(path.dirname(resolved), { recursive: true });
      if (opts.createIfAbsent) {
        await fsp.writeFile(resolved, String(content ?? ''), { encoding: 'utf8', flag: 'wx' });
      } else {
        await fsp.writeFile(resolved, String(content ?? ''), 'utf8');
      }
    },
  };
}

function createNodeSubprocessShim() {
  return {
    spawn(opts) {
      const [cmd, ...args] = opts.argv;
      const child = cpSpawn(cmd, args, {
        cwd: opts.cwd || process.cwd(),
        windowsHide: true,
        stdio: ['ignore', 'pipe', 'pipe'],
      });

      const stdoutCap = opts?.stdio?.stdout?.maxBytes ?? 65536;
      const stderrCap = opts?.stdio?.stderr?.maxBytes ?? 65536;
      let stdoutChunks = [];
      let stdoutLen = 0;
      let stderrChunks = [];
      let stderrLen = 0;
      let timedOut = false;

      child.stdout?.on('data', (buf) => {
        if (stdoutLen < stdoutCap) {
          const take = buf.subarray(0, stdoutCap - stdoutLen);
          stdoutChunks.push(take);
          stdoutLen += take.length;
        }
      });
      child.stderr?.on('data', (buf) => {
        if (stderrLen < stderrCap) {
          const take = buf.subarray(0, stderrCap - stderrLen);
          stderrChunks.push(take);
          stderrLen += take.length;
        }
      });

      const onAbort = () => {
        timedOut = true;
        try { child.kill(); } catch {}
      };
      if (opts.signal) {
        if (opts.signal.aborted) onAbort();
        else opts.signal.addEventListener('abort', onAbort, { once: true });
      }

      const done = new Promise((resolve) => {
        child.on('error', (err) => {
          stderrChunks.push(Buffer.from(err.message, 'utf8'));
          resolve({
            exitCode: 1,
            signal: null,
            timedOut,
          });
        });
        child.on('close', (code, sig) => {
          if (opts.signal) opts.signal.removeEventListener('abort', onAbort);
          resolve({
            exitCode: code ?? (timedOut ? 124 : 1),
            signal: sig,
            timedOut,
          });
        });
      });

      const collected = {
        stdout: {
          readFrom(offset = 0) {
            const text = Buffer.concat(stdoutChunks).toString('utf8');
            return { text: text.slice(offset) };
          },
        },
        stderr: {
          readFrom(offset = 0) {
            const text = Buffer.concat(stderrChunks).toString('utf8');
            return { text: text.slice(offset) };
          },
        },
      };

      return { done, collected };
    },
  };
}

function createAttachmentsShim(store) {
  return {
    async saveImage(buffer, opts = {}) {
      const id = `att_${crypto.randomBytes(8).toString('hex')}`;
      const mediaType = opts.mediaType || 'image/png';
      const ext = mediaType.includes('jpeg') ? '.jpg' : '.png';
      const filePath = path.join(store.attachmentsDir, `${id}${ext}`);
      await fsp.writeFile(filePath, buffer);
      return {
        attachmentId: id,
        mediaType,
        bytes: buffer.length,
        width: opts.width || 0,
        height: opts.height || 0,
        path: filePath,
      };
    },
    async readImage(ref) {
      const id = ref?.attachmentId;
      if (!id) throw new Error('missing attachmentId');
      for (const ext of ['.png', '.jpg', '.webp']) {
        const p = path.join(store.attachmentsDir, `${id}${ext}`);
        if (fs.existsSync(p)) {
          const data = await fsp.readFile(p);
          return { ref, data };
        }
      }
      throw new Error(`attachment not found: ${id}`);
    },
  };
}

function createWebSearchShim() {
  return {
    async search(query, opts = {}) {
      const maxResults = opts.maxResults || 5;
      const url = `https://html.duckduckgo.com/html/?q=${encodeURIComponent(query)}`;
      const res = await fetch(url, {
        headers: { 'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) agy-coach-mode/1.0' },
        signal: opts.signal,
      });
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const html = await res.text();
      const results = [];
      const linkRe = /<a[^>]+class="result__a"[^>]+href="([^"]+)"[^>]*>([\s\S]*?)<\/a>/gi;
      const snipRe = /<a[^>]+class="result__snippet"[^>]*>([\s\S]*?)<\/a>/gi;
      const snips = [];
      let m;
      while ((m = snipRe.exec(html)) !== null) {
        snips.push(m[1].replace(/<[^>]+>/g, '').replace(/\s+/g, ' ').trim());
      }
      let idx = 0;
      while ((m = linkRe.exec(html)) !== null && results.length < maxResults) {
        let href = m[1];
        const uddg = href.match(/uddg=([^&]+)/);
        if (uddg) {
          try { href = decodeURIComponent(uddg[1]); } catch {}
        }
        const title = m[2].replace(/<[^>]+>/g, '').replace(/\s+/g, ' ').trim();
        if (href.startsWith('http')) {
          results.push({ url: href, title, snippet: snips[idx] || '' });
        }
        idx += 1;
      }
      return { results };
    },
  };
}

export function buildHostContext(store) {
  const fsShim = createNodeFsShim();
  const subprocessShim = createNodeSubprocessShim();
  const attachmentsShim = createAttachmentsShim(store);
  const webShim = createWebSearchShim();

  const ctx = {
    fs: fsShim,
    subprocess: subprocessShim,
    attachments: attachmentsShim,
    web: webShim,
    get(serviceName) {
      if (serviceName === 'fs') return fsShim;
      if (serviceName === 'subprocess') return subprocessShim;
      if (serviceName === 'attachments') return attachmentsShim;
      if (serviceName === 'web') return webShim;
      return undefined;
    },
  };

  const config = store.resolveUpstreamConfig();
  const projection = createProjection(config);
  const facts = { platform: process.platform, cwd: process.cwd() };
  const deps = { config, projection, facts, ctx };

  const tools = new Map();
  for (const [name, factory] of TOOL_FACTORIES) {
    tools.set(name, factory(deps));
  }

  return { config, projection, facts, ctx, tools };
}

export function makeSessionProxy(sess) {
  return {
    get seq() {
      return sess.events.length;
    },
    header: {
      id: sess.id,
      cwd: sess.cwd || process.cwd(),
    },
    snapshotEvents(from = 0, to = sess.events.length) {
      return sess.events.filter((e) => e.seq >= from && e.seq <= to);
    },
  };
}

export function computeCoachState(store, sessionId) {
  const { config, projection } = buildHostContext(store);
  const sess = store.loadSession(sessionId);
  const proxy = makeSessionProxy(sess);
  const state = projection.stateFor(proxy);
  return { sess, state, config };
}

export function renderCoachStateBlock(store, sessionId) {
  const { sess, state, config } = computeCoachState(store, sessionId);
  const block = renderStateBlock(state, {
    failureThreshold: config.failureThreshold,
    sameMachine: config.sameMachine,
    platform: process.platform,
    cwd: sess.cwd || process.cwd(),
    allowCommands: config.allowCommands,
    maxResearchPerStep: config.maxResearchPerStep,
    maxStateBlockChars: config.maxStateBlockChars,
    screenshotEnabled: config.screenshotEnabled,
    screenshotMaxPerStep: config.screenshotMaxPerStep,
  });
  return { sess, state, block };
}

export async function executeUpstreamCoachTool(store, sessionId, toolName, args = {}) {
  const { tools } = buildHostContext(store);
  const tool = tools.get(toolName);
  if (!tool) throw new Error(`未知教练工具：${toolName}`);

  const sess = store.loadSession(sessionId);
  const proxy = makeSessionProxy(sess);
  const exec = {
    agent: {
      session: proxy,
      sandboxPolicy: { mode: 'workspace-write' },
    },
  };

  const value = await tool.execute(args, exec);
  const meta = typeof tool.output?.presentationMeta === 'function'
    ? tool.output.presentationMeta(args, value)
    : undefined;

  store.appendToolExecution(sess.id, toolName, args, meta, { isError: false });

  const blocks = typeof tool.output?.render === 'function'
    ? tool.output.render(args, value)
    : [{ type: 'text', text: JSON.stringify(value, null, 2) }];

  const content = blocks.map((b) => {
    if (b.type === 'text') return { type: 'text', text: b.text };
    return { type: 'text', text: JSON.stringify(b) };
  });

  return { value, meta, content };
}

export function listUpstreamToolSchemas(store) {
  const { tools } = buildHostContext(store);
  const list = [];
  for (const [name, tool] of tools.entries()) {
    list.push({
      name,
      description: tool.description,
      inputSchema: tool.parameters,
    });
  }
  return list;
}
