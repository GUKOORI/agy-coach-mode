# Coach Mode for Antigravity (`agy-coach-mode`)

[简体中文](README.md) | **English**

> A reverse-agentic AI coach that guides **YOU** to learn a tool hands-on—instead of doing the work for you.

This plugin is a 1:1 Antigravity port of [slimeball2026/DSH-Coach-mode](https://github.com/slimeball2026/DSH-Coach-mode) (MIT License). It preserves the original zero-dependency pure-JS state machine (`core/` + all 243 unit tests) and integrates natively with **Google Antigravity** via **MCP Server + Lifecycle Hooks + Sidecar Control Panel**:

- **One Step at a Time**: Once a learning plan is submitted, the injected state block only exposes the current step—preventing the model from spoiling or skipping ahead.
- **Hard Guard Against Doing Work for You (`PreToolUse` Hook)**: While Coach Mode is active, file-writing tools (`write_file`, `edit_file`, etc.) are deterministically blocked so the AI physically cannot edit files on your behalf.
- **Evidence-First Verification**: Supports read-only file checks, allowlisted read-only command checks, optional Windows window screenshot capture, and user screenshot/artifact verification. Saying "passed" in prose does not advance the state—it must be recorded via `coach_verify` and advanced via `coach_advance`.
- **Dynamic Scaffolding**: Automatically adjusts instruction detail per section (Level 3: step-by-step → Level 2: key hints → Level 1: hands-off) based on performance, without ever relaxing verification standards.
- **Quadruple Safety Master Switch (Always Easy to Turn Off)**:
  1. **OFF by Default & Zero Overhead**: Inactive sessions incur zero guards, zero injected prompts, and zero token overhead.
  2. **Per-Session Toggle Tool**: `coach_mode_toggle(action="on" | "off" | "status" | "reset")`.
  3. **Hook-Level Emergency Escape Hatch**: Typing `关闭教练模式`, `退出教练模式`, or `/coach off` physically flips the switch OFF in `PreInvocation` before the LLM even runs.
  4. **Sidecar Control Panel & Global Kill Switch**: Built-in Aux Pane UI showing live section/step progress, scaffold level, and a one-click global kill switch.

---

## Installation

1. Clone (or download & extract) this repository into your Antigravity global plugins directory:

```bash
git clone https://github.com/GUKOORI/agy-coach-mode.git ~/.gemini/config/plugins/agy-coach-mode
```

Windows PowerShell:

```powershell
git clone https://github.com/GUKOORI/agy-coach-mode.git "$env:USERPROFILE\.gemini\config\plugins\agy-coach-mode"
```

2. Restart Antigravity (or start a new conversation) and verify `agy-coach-mode` is enabled under **Customizations**.

> **Runtime**: Uses Antigravity's built-in Node.js runtime (`%APPDATA%\Antigravity\bin\agy-node.cmd` on Windows, or `node` in PATH)—no `npm install` required.

---

## Quick Start

- **Turn ON Coach Mode** in any conversation:
  > Turn on coach mode, I want to learn Git hands-on.
  *(or in Chinese: `开启教练模式，我想自己动手学 Git 基础操作`)*
- **Turn OFF Coach Mode** anytime:
  > `/coach off`
  *(or `关闭教练模式`, or click the toggle / global kill switch in the Coach Mode sidecar panel).*

---

## Project Structure

```text
agy-coach-mode/
├── plugin.json                 # Antigravity plugin manifest
├── mcp_config.json             # MCP Server config (10 tools: toggle + 9 coach tools)
├── hooks.json                  # SessionStart / PreInvocation / PreToolUse hooks
├── rules/AGENTS.md             # Minimal trigger & escape-hatch rules (zero bloat when OFF)
├── skills/coach-mode/SKILL.md  # Full Coach persona & workflow protocol
├── lib/
│   ├── store.mjs               # Per-session event log store & master switches
│   └── host-adapter.mjs        # DSH state machine <-> Node.js / Antigravity host shim
├── mcp/server.mjs              # Zero-dependency JSON-RPC stdio MCP server
├── scripts/hook-runner.mjs     # Write guard, state injection, image-upload capture & escape hatch
├── sidecars/coach_panel/       # Native Sidecar control panel (switches + live progress)
└── upstream/                   # Verbatim DSH-Coach-mode pure core & 243 unit tests (MIT)
```

---

## Credits & License

- Core state machine, tool definitions, localization, and all 243 unit tests are adapted from [slimeball2026/DSH-Coach-mode](https://github.com/slimeball2026/DSH-Coach-mode) by `slimeball2026` (MIT License).
- Licensed under the **MIT License** — see [LICENSE](LICENSE) for details.