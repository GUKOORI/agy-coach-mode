import readline from 'node:readline';
import { CoachStore } from '../lib/store.mjs';
import {
  computeCoachState,
  executeUpstreamCoachTool,
  listUpstreamToolSchemas,
  renderCoachStateBlock,
} from '../lib/host-adapter.mjs';

const SERVER_VERSION = '1.1.0';
const PROTOCOL_VERSION = '2024-11-05';
const VALID_TOGGLE_ACTIONS = new Set(['on', 'off', 'status', 'reset']);

const store = new CoachStore();

const TOGGLE_TOOL = {
  name: 'coach_mode_toggle',
  description:
    '【教练模式总开关】开启、关闭、查看状态或重置当前会话的教练模式。平时默认关闭（0 侵入）；只有用户明确想进入「教练模式」自己动手学工具时才传 action="on"；用户说「退出/关闭教练模式」时立即传 action="off" 恢复正常模式。',
  inputSchema: {
    type: 'object',
    properties: {
      action: {
        type: 'string',
        enum: ['on', 'off', 'status', 'reset'],
        description: 'on = 开启教练模式；off = 关闭并恢复正常模式；status = 查看当前开关与进度；reset = 清空本会话教练进度。',
      },
      cwd: {
        type: 'string',
        description: '可选：指定学习工作区目录路径。',
      },
      screenshot_enabled: {
        type: 'boolean',
        description: '可选：是否开启窗口截图核查能力（默认关闭）。',
      },
      session_id: {
        type: 'string',
        description: '可选：显式指定会话 ID（默认自动绑定当前会话）。',
      },
    },
    required: ['action'],
  },
};

function getAllTools() {
  return [TOGGLE_TOOL, ...listUpstreamToolSchemas(store)];
}

function send(msg) {
  process.stdout.write(`${JSON.stringify(msg)}\n`);
}

async function handleToggle(args = {}) {
  const action = args.action === undefined ? 'status' : String(args.action);
  if (!VALID_TOGGLE_ACTIONS.has(action)) {
    return {
      content: [{
        type: 'text',
        text: `无效的 action 参数：${JSON.stringify(args.action)}（仅支持 on / off / status / reset）。`,
      }],
      isError: true,
    };
  }

  const sid = store.resolveSessionId(args.session_id);
  if (typeof args.screenshot_enabled === 'boolean') {
    store.updateSettings({ screenshotEnabled: args.screenshot_enabled });
  }
  const settings = store.getSettings();

  if (action === 'on') {
    if (settings.globalDisabled) {
      return {
        content: [{
          type: 'text',
          text: '无法开启：侧边栏的「全局熔断开关」当前处于关闭状态。请先在「教练模式」侧边栏面板关闭全局熔断后再开启。',
        }],
        isError: true,
      };
    }
    const sess = store.setSessionEnabled(sid, true, args.cwd);
    const { block } = renderCoachStateBlock(store, sess.id);
    return {
      content: [{
        type: 'text',
        text: `✅ 教练模式已开启（会话 ${sess.id.slice(0, 8)}，工作目录：${sess.cwd}）。\n`
          + '文件写守卫（PreToolUse）与每轮状态块注入（PreInvocation）现已生效。\n'
          + '随时说「关闭教练模式」或在侧边栏点一键关闭即可恢复正常猫猫模式。\n\n'
          + block,
      }],
    };
  }

  if (action === 'off') {
    const sess = store.setSessionEnabled(sid, false, args.cwd);
    return {
      content: [{
        type: 'text',
        text: `🟢 教练模式已关闭（会话 ${sess.id.slice(0, 8)}）。文件写守卫与状态块注入已解除，已恢复正常猫猫模式（原进度保留，随时可再开）。`,
      }],
    };
  }

  if (action === 'reset') {
    const sess = store.resetSession(sid, { keepEnabled: false });
    return {
      content: [{
        type: 'text',
        text: `🔄 会话 ${sess.id.slice(0, 8)} 的教练模式进度已清空，并已切回关闭状态。`,
      }],
    };
  }

  const active = store.isCoachActive(sid);
  const { sess, state } = computeCoachState(store, sid);
  return {
    content: [{
      type: 'text',
      text: [
        `会话 ID: ${sess.id}`,
        `全局熔断: ${settings.globalDisabled ? '已熔断（全部关闭）' : '正常'}`,
        `当前会话教练开关: ${sess.enabled ? '已开启' : '已关闭'}`,
        `实际生效状态: ${active ? '教练模式运行中' : '正常模式'}`,
        `当前阶段: ${state.phase}`,
        `工作目录: ${sess.cwd}`,
        `窗口截图核查: ${settings.screenshotEnabled ? '已开启' : '已关闭'}`,
      ].join('\n'),
    }],
  };
}

async function handleCallTool(name, args = {}) {
  if (typeof name !== 'string' || !name.trim()) {
    return {
      content: [{ type: 'text', text: '教练模式错误：缺少有效的工具名称。' }],
      isError: true,
    };
  }

  const safeArgs = args && typeof args === 'object' && !Array.isArray(args) ? args : {};

  if (name === 'coach_mode_toggle') {
    return await handleToggle(safeArgs);
  }

  const sid = store.resolveSessionId(safeArgs.session_id);
  if (!store.isCoachActive(sid)) {
    const settings = store.getSettings();
    const why = settings.globalDisabled
      ? '侧边栏「全局熔断开关」已关闭教练模式。'
      : '当前会话尚未开启教练模式。';
    return {
      content: [{
        type: 'text',
        text: `教练工具 ${name} 未执行：${why} 如用户确实想进入教练模式，请先调用 coach_mode_toggle(action="on")。`,
      }],
      isError: true,
    };
  }

  const cleanArgs = { ...safeArgs };
  delete cleanArgs.session_id;
  const res = await executeUpstreamCoachTool(store, sid, name, cleanArgs);
  return { content: res.content };
}

async function handleRequest(req) {
  if (!req || typeof req !== 'object' || Array.isArray(req)) {
    send({
      jsonrpc: '2.0',
      id: null,
      error: { code: -32600, message: 'Invalid Request' },
    });
    return;
  }

  const { id, method, params } = req;

  // JSON-RPC notifications (no id, or notifications/*) must not receive a response
  if (id === undefined || (typeof method === 'string' && method.startsWith('notifications/'))) {
    return;
  }

  if (typeof method !== 'string' || !method) {
    send({
      jsonrpc: '2.0',
      id,
      error: { code: -32600, message: 'Invalid Request: missing method' },
    });
    return;
  }

  try {
    if (method === 'initialize') {
      send({
        jsonrpc: '2.0',
        id,
        result: {
          protocolVersion: PROTOCOL_VERSION,
          capabilities: { tools: {} },
          serverInfo: { name: 'agy-coach-mode', version: SERVER_VERSION },
        },
      });
    } else if (method === 'tools/list') {
      send({ jsonrpc: '2.0', id, result: { tools: getAllTools() } });
    } else if (method === 'tools/call') {
      const result = await handleCallTool(params?.name, params?.arguments || {});
      send({ jsonrpc: '2.0', id, result });
    } else if (method === 'ping') {
      send({ jsonrpc: '2.0', id, result: {} });
    } else {
      send({
        jsonrpc: '2.0',
        id,
        error: { code: -32601, message: `Method not found: ${method}` },
      });
    }
  } catch (err) {
    if (method === 'tools/call') {
      send({
        jsonrpc: '2.0',
        id,
        result: {
          content: [{ type: 'text', text: `教练模式错误：${err?.message || String(err)}` }],
          isError: true,
        },
      });
    } else {
      send({
        jsonrpc: '2.0',
        id,
        error: { code: -32603, message: err?.message || 'Internal error' },
      });
    }
  }
}

let queue = Promise.resolve();
const rl = readline.createInterface({ input: process.stdin, terminal: false });

rl.on('line', (line) => {
  const trimmed = line.trim();
  if (!trimmed) return;
  queue = queue.then(async () => {
    let req;
    try {
      req = JSON.parse(trimmed);
    } catch {
      send({
        jsonrpc: '2.0',
        id: null,
        error: { code: -32700, message: 'Parse error' },
      });
      return;
    }
    await handleRequest(req);
  }).catch(() => {
    // Keep queue alive across unexpected failures
  });
});

rl.on('close', () => {
  queue.finally(() => {
    process.exit(0);
  });
});
