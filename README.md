# 教练模式 · Coach Mode for Antigravity (`agy-coach-mode`)

**简体中文** | [English](README.en.md)

> 让 AI 带你**自己动手**学会一个工具，而不是替你做完。

本插件将 [slimeball2026/DSH-Coach-mode](https://github.com/slimeball2026/DSH-Coach-mode)（MIT 开源）的**纯 JS 状态机核心** 1:1 移植到了 **Google Antigravity** 插件体系中，并通过 Antigravity 原生 **MCP Server + 生命周期 Hooks + Sidecar 侧边栏面板** 实现：

- **一次只给一步**：计划提交后，状态块只暴露当前一步，绝不剧透跳步。
- **硬拦截代做（`PreToolUse` Hook）**：开启教练模式后，确定性拒绝 `write_file` / `edit_file` 等写文件工具，物理防止 AI 替你改代码。
- **强制取证核查**：支持文件核查、只读白名单命令核查、Windows 窗口截图核查与用户截图/工质核查；嘴上说“通过了”不算，必须走 `coach_verify` 落盘后 `coach_advance` 才能解锁下一步。
- **动态脚手架递减**：根据每个板块的实际表现自动调整讲解详细度（3 级手把手 → 2 级给要点 → 1 级放手），但验收标准绝不放水。
- **四重安全总开关（绝不担心切不回正常模式）**：
  1. **默认关闭、零侵入**：未开启时不拦写文件、不注状态块、不占上下文；
  2. **按会话开关工具**：`coach_mode_toggle(action="on" | "off" | "status" | "reset")`；
  3. **钩子级口令逃生舱**：对话中直接发「关闭教练模式 / 退出教练模式 / `/coach off`」，`PreInvocation` 钩子会在模型运行前直接物理关闭开关；
  4. **侧边栏控制台 & 全局紧急熔断**：原生 Sidecar 面板可实时查看进度条、步骤状态，并提供一键全局熔断按钮。

---

## 安装方法

1. 将本仓库克隆（或下载解压）到 Antigravity 的全局插件目录：

```bash
git clone https://github.com/GUKOORI/agy-coach-mode.git ~/.gemini/config/plugins/agy-coach-mode
```

Windows PowerShell 示例：

```powershell
git clone https://github.com/GUKOORI/agy-coach-mode.git "$env:USERPROFILE\.gemini\config\plugins\agy-coach-mode"
```

2. 重启 Antigravity（或新开会话），在 **Customizations / 插件管理** 中确认 `agy-coach-mode` 已启用。

> **运行环境**：依赖 Node.js（Antigravity 内置 Node 运行时，无需额外 `npm install`）。

---

## 快速上手

- **开启教练模式**：在任意会话中说：
  > 开启教练模式，我想自己动手学 Git 基础操作
- **退出教练模式**：随时说：
  > 关闭教练模式
  或输入 `/coach off`，或点击侧边栏「教练模式」面板里的关闭/熔断开关。

---

## 目录结构

```text
agy-coach-mode/
├── plugin.json                 # Antigravity 插件清单
├── mcp_config.json             # MCP Server 配置（暴露 10 个工具）
├── hooks.json                  # SessionStart / PreInvocation / PreToolUse 钩子
├── rules/AGENTS.md             # 极简触发与逃生规则（平时零开销）
├── skills/coach-mode/SKILL.md  # 完整教练人设与操作规程
├── lib/
│   ├── store.mjs               # 按会话事件日志存储与双保险开关状态
│   └── host-adapter.mjs        # DSH 状态机与 Node.js / Antigravity 宿主适配层
├── mcp/server.mjs              # 零依赖 JSON-RPC stdio MCP 服务
├── scripts/hook-runner.mjs     # 写守卫、状态块注入、纯截图工质捕获与逃生舱钩子
├── sidecars/coach_panel/       # 原生 Sidecar 侧边栏控制台（总开关 + 进度看板）
└── upstream/                   # 原版 DSH-Coach-mode 纯核心与 243 个单测（MIT）
```

---

## 致谢与开源许可

- 核心状态机、工具定义、中英文文案及 243 个单元测试完整源自 [slimeball2026/DSH-Coach-mode](https://github.com/slimeball2026/DSH-Coach-mode)（原作者 `slimeball2026`，MIT License）。
- 本项目遵循 **MIT License** 开源，详见 [LICENSE](LICENSE)。
