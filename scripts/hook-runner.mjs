import fs from 'node:fs';
import path from 'node:path';
import { CoachStore } from '../lib/store.mjs';
import { renderCoachStateBlock } from '../lib/host-adapter.mjs';
import { createCoachGuard } from '../upstream/guard.js';

const WRITE_TOOL_NAMES = new Set([
  'write_file',
  'edit_file',
  'replace_file_content',
  'multi_replace_file_content',
  'write_to_file',
  'apply_patch',
  'multi_edit',
  'create_file',
  'patch_file',
]);

const READ_TOOL_NAMES = new Set(['read_file', 'view_file']);

const ESCAPE_OFF_RE = /(退出|关闭|停止|取消|解除)\s*教练(模式)?|恢复正常(猫猫)?模式|\/coach[\s_-]?off\b|\bcoach[\s_-]?mode[\s_-]?off\b|\bturn\s+off\s+coach\s+mode\b/i;

function readStdin() {
  return new Promise((resolve) => {
    let data = '';
    process.stdin.setEncoding('utf8');
    process.stdin.on('data', (chunk) => { data += chunk; });
    process.stdin.on('end', () => resolve(data));
    process.stdin.on('error', () => resolve(''));
  });
}

function getWorkspaceCwd(payload) {
  const ws = payload?.workspacePaths;
  if (Array.isArray(ws) && ws.length > 0 && typeof ws[0] === 'string' && ws[0].trim()) {
    return ws[0].trim();
  }
  if (typeof payload?.cwd === 'string' && payload.cwd.trim()) {
    return payload.cwd.trim();
  }
  return process.cwd();
}

function detectRecentUploadedImages(payload, sess) {
  const found = [];
  const seen = new Set();

  // 1. Check explicit attachments on hook payload if provided by host
  const rawAtts = payload?.attachments || payload?.userAttachments || [];
  if (Array.isArray(rawAtts)) {
    for (const att of rawAtts) {
      const id = String(att?.id || att?.name || path.basename(String(att?.path || '')) || '').trim();
      if (id && !seen.has(id)) {
        seen.add(id);
        found.push({ id, mediaType: att?.mediaType || 'image/png', bytes: Number(att?.bytes) || 1 });
      }
    }
  }

  // 2. Scan artifactDirectoryPath/.user_uploaded for newly uploaded images since last session update
  const artDir = payload?.artifactDirectoryPath;
  if (typeof artDir === 'string' && artDir.trim()) {
    const uploadDir = path.join(artDir, '.user_uploaded');
    try {
      if (fs.existsSync(uploadDir)) {
        const sinceMs = Math.max(
          Date.now() - 120_000,
          sess?.updatedAt ? Date.parse(sess.updatedAt) - 5000 : 0,
        );
        const alreadyRecorded = new Set();
        for (const ev of sess?.events || []) {
          if (ev?.type === 'user/message' && Array.isArray(ev?.data?.content)) {
            for (const b of ev.data.content) {
              if (b?.attachment?.attachmentId) alreadyRecorded.add(b.attachment.attachmentId);
            }
          }
        }
        const files = fs.readdirSync(uploadDir)
          .filter((f) => /\.(png|jpe?g|webp|gif)$/i.test(f))
          .map((f) => {
            const full = path.join(uploadDir, f);
            const st = fs.statSync(full);
            return { name: f, mtimeMs: st.mtimeMs, size: st.size };
          })
          .filter((f) => f.mtimeMs >= sinceMs && !alreadyRecorded.has(f.name))
          .sort((a, b) => a.mtimeMs - b.mtimeMs);

        for (const f of files) {
          if (!seen.has(f.name)) {
            seen.add(f.name);
            const ext = path.extname(f.name).toLowerCase();
            const mediaType = ext === '.jpg' || ext === '.jpeg' ? 'image/jpeg'
              : ext === '.webp' ? 'image/webp' : 'image/png';
            found.push({ id: f.name, mediaType, bytes: f.size || 1 });
          }
        }
      }
    } catch {
      // Ignore scan errors
    }
  }

  return found;
}

function handleSessionStart(store, payload) {
  const cid = payload?.conversationId || '';
  if (cid) store.touchCurrentSession(cid, getWorkspaceCwd(payload));
  return {};
}

function handlePreInvocation(store, payload) {
  const cid = payload?.conversationId || '';
  const cwd = getWorkspaceCwd(payload);
  if (cid) store.touchCurrentSession(cid, cwd);

  const lastUserInput = String(payload?.lastUserInput || '').trim();

  // 硬逃生舱：用户一说“退出/关闭教练模式 / 恢复正常模式”或 `/coach off`，在模型运行前直接物理关闭开关
  if (cid && lastUserInput && ESCAPE_OFF_RE.test(lastUserInput)) {
    const sess = store.loadSession(cid);
    if (sess.enabled) {
      store.setSessionEnabled(cid, false, cwd);
      return {
        injectSteps: [{
          systemMessage: {
            systemMessage:
              '<coach-mode-off>教练模式已按用户逃生指令立即关闭，文件写守卫已解除。请立刻恢复正常温暖的猫猫助手身份回应用户。</coach-mode-off>',
          },
        }],
      };
    }
    return {};
  }

  if (!cid || !store.isCoachActive(cid)) {
    return {};
  }

  const sess = store.loadSession(cid);
  const mediaAttachments = detectRecentUploadedImages(payload, sess);
  if (lastUserInput || mediaAttachments.length > 0) {
    store.recordUserMessage(cid, lastUserInput, mediaAttachments);
  }

  const { block } = renderCoachStateBlock(store, cid);
  return {
    injectSteps: [{
      systemMessage: {
        systemMessage: `<coach-mode-state>\n${block}\n</coach-mode-state>`,
      },
    }],
  };
}

function mapWriteToolName(tname) {
  if (tname === 'apply_patch') return 'apply_patch';
  if (tname.includes('edit') || tname.includes('replace') || tname.includes('patch')) return 'edit';
  return 'write';
}

function handlePreToolUse(store, payload) {
  const cid = payload?.conversationId || '';
  if (!cid || !store.isCoachActive(cid)) {
    return { decision: 'allow' };
  }

  const tc = payload?.toolCall || {};
  const tname = String(tc.name || '');
  const rawArgs = tc.args ?? tc.arguments ?? tc.input;
  const targs = (rawArgs && typeof rawArgs === 'object' && !Array.isArray(rawArgs)) ? rawArgs : {};
  const settings = store.getSettings();
  const guard = createCoachGuard({ notesDir: settings.notesDir });
  const cwd = getWorkspaceCwd(payload);

  if (WRITE_TOOL_NAMES.has(tname)) {
    const mapped = mapWriteToolName(tname);
    const reason = guard({
      name: mapped,
      arguments: targs,
      agent: { session: { header: { cwd } } },
    });
    if (reason) {
      return {
        decision: 'deny',
        reason: `[教练模式防代做守卫] ${reason}（如需恢复正常写文件，请让用户说「关闭教练模式」或在侧边栏关闭开关）`,
      };
    }
  }

  if (READ_TOOL_NAMES.has(tname)) {
    const filePath = String(
      targs.Path || targs.path || targs.AbsolutePath || targs.file_path || targs.TargetFile || '',
    );
    const reason = guard({
      name: 'read',
      arguments: { file_path: filePath },
      agent: { session: { header: { cwd } } },
    });
    if (reason) {
      return {
        decision: 'deny',
        reason: `[教练模式记录守卫] ${reason}`,
      };
    }
  }

  return { decision: 'allow' };
}

async function main() {
  const raw = await readStdin();
  let payload = {};
  try {
    const parsed = raw.trim() ? JSON.parse(raw) : {};
    payload = parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? parsed : {};
  } catch {
    payload = {};
  }

  const event = String(payload?.hookEventName || payload?.event || '');
  const store = new CoachStore();
  let out = {};

  if (event === 'SessionStart') {
    out = handleSessionStart(store, payload);
  } else if (event === 'PreInvocation') {
    out = handlePreInvocation(store, payload);
  } else if (event === 'PreToolUse') {
    out = handlePreToolUse(store, payload);
  } else if (payload?.toolCall) {
    out = handlePreToolUse(store, payload);
  }

  process.stdout.write(`${JSON.stringify(out)}\n`);
}

main().catch(() => {
  process.stdout.write('{}\n');
});
