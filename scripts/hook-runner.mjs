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
]);

const READ_TOOL_NAMES = new Set(['read_file', 'view_file']);

const ESCAPE_OFF_RE = /^(退出|关闭|停止|取消|解除)教练模式|\/coach[\s_-]?off\b|关闭教练/i;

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

  // 硬逃生舱：用户一说“退出/关闭教练模式”或 `/coach off`，在模型运行前直接物理关闭开关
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

  if (lastUserInput) {
    store.recordUserMessage(cid, lastUserInput, false);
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

function handlePreToolUse(store, payload) {
  const cid = payload?.conversationId || '';
  if (!cid || !store.isCoachActive(cid)) {
    return { decision: 'allow' };
  }

  const tc = payload?.toolCall || {};
  const tname = String(tc.name || '');
  const targs = (tc.args && typeof tc.args === 'object') ? tc.args : {};
  const settings = store.getSettings();
  const guard = createCoachGuard({ notesDir: settings.notesDir });
  const cwd = getWorkspaceCwd(payload);

  if (WRITE_TOOL_NAMES.has(tname)) {
    const mapped = tname.includes('edit') || tname.includes('replace') ? 'edit' : 'write';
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
    const filePath = String(targs.Path || targs.AbsolutePath || targs.file_path || '');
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
    payload = raw.trim() ? JSON.parse(raw) : {};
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
