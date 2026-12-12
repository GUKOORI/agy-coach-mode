# Coach Mode for Antigravity (`agy-coach-mode`)

[![CI](https://github.com/GUKOORI/agy-coach-mode/actions/workflows/ci.yml/badge.svg)](https://github.com/GUKOORI/agy-coach-mode/actions/workflows/ci.yml)
![Version](https://img.shields.io/badge/version-1.1.0-blue)
![License: MIT](https://img.shields.io/badge/license-MIT-green)

[简体中文](README.md) | **English**

> A reverse-agentic AI coach that guides **YOU** to learn a tool hands-on—instead of doing the work for you.

This plugin is a zero-dependency 1:1 **Google Antigravity 2.40+** port of [slimeball2026/DSH-Coach-mode](https://github.com/slimeball2026/DSH-Coach-mode) (MIT License). It preserves the original pure-JS state machine (`upstream/core/` + all 243 unit tests) and integrates natively with Antigravity via **MCP Server + Lifecycle Hooks + Sidecar Control Panel**:

- **One Step at a Time**: Once a learning plan is submitted, the injected state block only exposes the current step—preventing the model from spoiling or skipping ahead.
- **Hard Guard Against Doing Work for You (`PreToolUse` Hook)**: While Coach Mode is active, file-writing tools (`write_file`, `edit_file`, `apply_patch`, `multi_edit`, etc.) are deterministically blocked so the AI physically cannot edit files on your behalf.
- **Evidence-First Verification**: Supports read-only file checks, allowlisted read-only command checks, optional Windows window screenshot capture, and user screenshot/artifact verification. Saying "passed" in prose does not advance the state—it must be recorded via `coach_verify` and advanced via `coach_advance`.
- **Dynamic Scaffolding**: Automatically adjusts instruction detail per section (Level 3: step-by-step → Level 2: key hints → Level 1: hands-off) based on performance, without ever relaxing verification standards.
- **Quadruple Safety Master Switch (Always Easy to Turn Off)**:
  1. **OFF by Default & Zero Overhead**: Inactive sessions incur zero guards, zero injected prompts, and zero token overhead.
  2. **Per-Session Toggle Tool**: `coach_mode_toggle(action="on" | "off" | "status" | "reset")`.
  3. **Hook-Level Emergency Escape Hatch**: Typing `关闭教练模式`, `退出教练模式`, `恢复正常模式`, or `/coach off` physically flips the switch OFF in `PreInvocation` before the LLM even runs.
  4. **Polished Sidecar Control Panel & Global Kill Switch (v1.1.0)**: Dark glassmorphism Aux Pane UI with live connection status, multi-session selector, per-step roadmap icons, scaffold level & verification badges, copyable escape commands, and a one-click global kill switch.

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

> **Runtime**: Pure Node.js built-ins with zero external dependencies (compatible with Antigravity 2.40+'s bundled Node.js runtime—no `npm install` required).

---

## Quick Start

- **Turn ON Coach Mode** in any conversation:
  > Turn on coach mode, I want to learn Git hands-on.
  *(or in Chinese: `开启教练模式，我想自己动手学 Git 基础操作`)*
- **Turn OFF Coach Mode** anytime:
  > `/coach off`
  *(or `关闭教练模式` / `退出教练模式` / `恢复正常模式`, or click the toggle / global kill switch in the Coach Mode sidecar panel).*

---

## Running Tests

The repository ships with **257 zero-dependency automated tests** (243 upstream DSH core unit tests + 14 Antigravity adapter, hook, MCP, and Sidecar E2E tests):

```bash
# Run full suite (upstream + adapter/E2E)
npm test

# Run upstream pure-core unit tests only (243 tests)
npm run test:upstream

# Run Antigravity adapter, hook, MCP, and sidecar E2E tests only (14 tests)
npm run test:adapter
```

Windows PowerShell (using Antigravity's bundled Node runtime):

```powershell
& "$env:APPDATA\Antigravity\bin\agy-node.cmd" scripts/run-tests.mjs all
```

---

## Project Structure

```text
agy-coach-mode/
├── plugin.json                 # Antigravity 2.40 plugin manifest (v1.1.0)
├── package.json                # Zero-dependency test scripts
├── mcp_config.json             # MCP Server config (10 tools: toggle + 9 coach tools)
├── hooks.json                  # SessionStart / PreInvocation / PreToolUse hooks
├── rules/AGENTS.md             # Minimal trigger & escape-hatch rules (zero bloat when OFF)
├── skills/coach-mode/SKILL.md  # Full Coach persona & workflow protocol
├── lib/
│   ├── store.mjs               # Atomic event log store & master switches
│   └── host-adapter.mjs        # DSH state machine <-> Node.js / Antigravity host shim
├── mcp/server.mjs              # Zero-dependency MCP 2024-11-05 JSON-RPC stdio server
├── scripts/
│   ├── hook-runner.mjs         # Write guard, state injection, image-upload capture & escape hatch
│   └── run-tests.mjs           # Cross-platform test runner
├── sidecars/coach_panel/       # Native Sidecar control panel (switches + live progress & steps)
├── test/                       # Adapter, hook, MCP & sidecar E2E test suite
└── upstream/                   # Verbatim DSH-Coach-mode pure core & 243 unit tests (MIT)
```

---

## Credits & License

- Core state machine, tool definitions, localization, and all 243 unit tests are adapted from [slimeball2026/DSH-Coach-mode](https://github.com/slimeball2026/DSH-Coach-mode) by `slimeball2026` (MIT License).
- Licensed under the **MIT License** — see [LICENSE](LICENSE) for details.
