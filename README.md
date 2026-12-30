<div align="center">

<img src="assets/watchtower-logo.svg" alt="Watchtower logo" width="104" />

# Watchtower

### Every coding agent, one desktop workspace.

Run Claude Code, Codex, Gemini CLI and more on your own projects. Let them hand work to each other,\
review every change, and see what your pull requests cost.

[![Latest release](https://img.shields.io/github/v/release/Pasquale-Favella/watchtower?style=flat-square&color=1e3a8a&label=release)](https://github.com/Pasquale-Favella/watchtower/releases/latest)
[![License: MIT](https://img.shields.io/badge/license-MIT-blue?style=flat-square)](LICENSE)
[![Windows | macOS | Linux](https://img.shields.io/badge/platform-Windows%20%7C%20macOS%20%7C%20Linux-lightgrey?style=flat-square)](#install)
[![Local-first](https://img.shields.io/badge/privacy-local--first-success?style=flat-square)](#data--privacy)

**[Download](#install)** · [Quick start](#quick-start) · [Features](#features) · [Supported tools](#supported-tools) · [Privacy](#data--privacy) · [FAQ](#faq) · [Docs](#documentation)

</div>

<p align="center">
<picture>
  <source media="(prefers-color-scheme: dark)" srcset="assets/screenshots/workspace-dark.webp" />
  <img src="assets/screenshots/workspace.webp" alt="A Workspace chat where Claude Code finishes a group booking feature while Codex and Gemini work on tasks it delegated, with the uncommitted diff on the right and chats from four projects grouped by status in the sidebar" width="100%" />
</picture>
</p>

<p align="center"><sub>One request, three agents. Claude writes the feature, Codex takes the API and Gemini tests the page.<br />Every screenshot here shows the real app with demo data.</sub></p>

## Why Watchtower

Coding agents live in a dozen separate CLIs. Each has its own login, its own history and its own idea of what happened. Watchtower gives them one home:

- **Run them.** Chat with any supported agent in your real projects. Every chat has its own terminal, browser and file editor, plus diff review in Git projects.
- **Watch them.** See spend, tokens and retries for every session your [supported tools](#supported-tools) save to disk, even the ones you ran outside Watchtower.
- **Improve them.** Ask a coach about your own history, and turn the work you repeat into reusable `SKILL.md` files.

**No account. No telemetry. No middleman.** Watchtower is free and open source, runs no model of its own and never proxies your traffic. Your agents keep the logins they already have.

## Quick start

1. **[Install Watchtower](#install)** and open it. It finds the supported coding agents already on your machine, and shows their sign-in status when they report it.
2. **Add a project** with `Mod+O`. Any local folder works, with or without Git. For a quick idea, `Mod+Alt+N` starts a chat with no project.
3. **Pick an agent, choose what it may do without asking, and send a message.** Approvals and questions appear in the chat.

Already have months of agent sessions? Switch to **Analytics** in the sidebar. Watchtower imports the history it finds and keeps it current.

> `Mod` is `⌘` on macOS and `Ctrl` on Windows and Linux. In Analytics, `Mod+K` opens the command palette.

## Features

### Put your agents on the same team

Start with one agent and let it bring in others, even on a different tool or model.

- **Delegated tasks.** Each delegate works in its own conversation, and its result comes back to the agent that asked. A delegate never gets more access than the agent that started it.
- **Side chats.** Explore a question without derailing the main chat, then **Bring back** what you found with your next message.
- **Switch agents mid-chat.** Between replies, pick another agent. It receives a bounded summary of the conversation so far.
- **One list for everything.** Chats from every project are grouped by status, so you see at once which agent needs you.

### See the work, not just the summary

An agent can open your dev server inside the chat, try the page and fix what it finds. You watch the same tab, and you can take back control of it at any time.

<p align="center">
<picture>
  <source media="(prefers-color-scheme: dark)" srcset="assets/screenshots/browser-dark.webp" />
  <img src="assets/screenshots/browser.webp" alt="An agent testing a travel booking page at phone size in the browser beside the chat, with a table of what it checked and the button size it fixed" width="100%" />
</picture>
</p>

- **Browser.** Pick an element or annotate a screenshot, and attach it to your prompt. [More](docs/workspace-browser.md)
- **Diff review.** Read working-tree, staged, branch or commit changes, leave inline notes for the agent, then stage and commit.
- **Terminals.** They open in the chat's checkout and keep running when you switch chats.
- **Pull requests.** Create, review and merge them, and check their CI, on GitHub through the `gh` CLI. GitLab, Bitbucket, Azure DevOps and Forgejo work too, with the actions each one supports.
- **Mobile devices.** Control Android devices and emulators (`adb`). On macOS, launch apps and take screenshots in iOS simulators (`simctl`).

<details>
<summary><b>Projects, checkouts and persistence</b></summary>

<br />

Register any local folder, create a new repository or clone one. Git projects support branches and worktrees, and a plain folder can be turned into a Git repository in place. **No project** chats get a new app-managed folder each time. Tasks, conversations and runs are stored locally and survive restarts. A run that was interrupted is flagged so you can recover it.

</details>

### Know what your pull requests cost

When a pull request's link appears in an agent session, Watchtower links that session's spend to it from that point on. You see the cost of each one and which models did the work. Spend from before the link appears is shown separately.

<p align="center">
<picture>
  <source media="(prefers-color-scheme: dark)" srcset="assets/screenshots/pull-requests-dark.webp" />
  <img src="assets/screenshots/pull-requests.webp" alt="The Pull requests section: spend per pull request, eleven in the last 30 days, with the sessions, calls and models behind it" width="100%" />
</picture>
</p>

That is one of eight Analytics sections. They share the same period and provider filters, except the coach, which can read your whole history. The shortcuts work while Analytics is open.

| Section | Shortcut | What it answers |
|---|---|---|
| **Overview** | `Mod+1` | How much did I spend, and how efficiently? |
| **Sessions** | `Mod+2` | What exactly happened, turn by turn, and what did each call cost? |
| **Pull requests** | `Mod+3` | How much spend is linked to this pull request? |
| **Spend** | `Mod+4` | Which models and projects is the money going to? |
| **Optimize** | `Mod+5` | What should I change, and what is the evidence? |
| **Models** | `Mod+6` | What does each model cost me, and which prices are missing? |
| **Compare** | `Mod+7` | Which of two models works better on my own code? |
| **Coach & Skills** | `Mod+8` | How do I improve? |

<details>
<summary><b>See the Overview</b>: total spend, one-shot success rate, daily spend, top models and activities</summary>

<br />

<p align="center">
<picture>
  <source media="(prefers-color-scheme: dark)" srcset="assets/screenshots/analytics-dark.webp" />
  <img src="assets/screenshots/analytics.webp" alt="The Analytics Overview for the last 30 days: total spend, sessions and calls, one-shot success rate, daily spend, top models and top activities" width="100%" />
</picture>
</p>

</details>

**Numbers you can trust.** Prices come from [LiteLLM](https://github.com/BerriAI/litellm), with a bundled snapshot as a fallback. Your own price overrides apply instantly. A model without a known price is flagged, never given a made-up rate. Amounts can be shown in your currency through [Frankfurter](https://www.frankfurter.app/) exchange rates.

### Ask a coach that has read your history

**Coach & Skills** is a chat with any connected agent that answers from your real usage, through a read-only connection to your local ledger.

<p align="center">
<picture>
  <source media="(prefers-color-scheme: dark)" srcset="assets/screenshots/coach-dark.webp" />
  <img src="assets/screenshots/coach.webp" alt="A Coach & Skills chat answering where the money went in the last 30 days, with spend by kind of work, the cost of retries and an offer to turn repeated checks into a skill" width="100%" />
</picture>
</p>

It also writes skills with you. Watchtower suggests patterns it found in your history. Pick one, and the agent drafts a `SKILL.md` from what you really ran. **Save…** writes it to disk.

### Always one shortcut away

Watchtower can live in the system tray. `Mod+Alt+O` works system-wide: it brings the window forward or, when the window is hidden, floats a small **orb** with a spend panel. Press it again to open the full app.

## Install

Download the installer for your platform. Each link fetches the file from the [latest release](https://github.com/Pasquale-Favella/watchtower/releases/latest).

| Platform | Download | Then |
|---|---|---|
| **Windows** (x64) | [`Watchtower-win-x64.exe`](https://github.com/Pasquale-Favella/watchtower/releases/latest/download/Watchtower-win-x64.exe) | Run the installer |
| **macOS** (Apple Silicon and Intel) | [`Watchtower-mac-universal.dmg`](https://github.com/Pasquale-Favella/watchtower/releases/latest/download/Watchtower-mac-universal.dmg) | Open the DMG and drag Watchtower into Applications |
| **Linux** (x64) | [`Watchtower-linux-x86_64.AppImage`](https://github.com/Pasquale-Favella/watchtower/releases/latest/download/Watchtower-linux-x86_64.AppImage) | `chmod +x Watchtower-linux-x86_64.AppImage && ./Watchtower-linux-x86_64.AppImage` |
| **Linux** (Debian/Ubuntu) | [`Watchtower-linux-amd64.deb`](https://github.com/Pasquale-Favella/watchtower/releases/latest/download/Watchtower-linux-amd64.deb) | `sudo apt install ./Watchtower-linux-amd64.deb` |

> [!WARNING]
> Installers are not code-signed: Windows builds are unsigned and macOS builds are ad-hoc signed. Windows may show a SmartScreen "unknown publisher" warning. If macOS blocks the app, choose **Open Anyway** in System Settings → Privacy & Security. See [releases](docs/releases.md).

> [!IMPORTANT]
> **macOS only:** Analytics needs **Full Disk Access** (System Settings → Privacy & Security) to read session files in protected locations. If a scan finds nothing, Settings links you to that pane. Windows and Linux need no such permission.

Watchtower checks for updates and downloads them in the background; it installs one only when you ask. On macOS it only checks and links to the release page. The `.deb` package doesn't update itself, so download the new one from there. You can turn automatic updates off in Settings. To build from source, see [Development](#development).

## Supported tools

**Agents you can run** in Workspace and Coach & Skills, detected automatically once installed:

> Claude Code · Codex · Gemini CLI · OpenCode · GitHub Copilot CLI · Cursor Agent · Cline · Kilo Code · Goose · Qwen Code · Kimi CLI · Grok Build · Droid · Pi · and more

More can be added in Settings › Providers: agents from the public Agent Client Protocol registry, or any local ACP agent command.

Claude Code runs on the Claude Agent SDK, Codex on its native App Server when available, and the rest on the [Agent Client Protocol](https://agentclientprotocol.com). Each agent signs in its own way, through its existing CLI login or its configured credentials. Model, mode and access controls appear when the agent supports them.

<details>
<summary><b>Sources Analytics reads</b>: 38 tools, detected from the data they already keep on disk</summary>

<br />

- Claude Code (including `CLAUDE_CONFIG_DIRS`) and Claude Desktop
- Codex, GitHub Copilot (CLI, VS Code/VSCodium, JetBrains, OTel), Cursor, Cursor Agent, OpenCode
- Gemini CLI, Antigravity, Grok, Qwen, Kimi, Kimi Code CLI, Kiro, Mistral Vibe, Hermes, LingTai TUI, Pi / OMP, OpenClaw, OpenDesign, QuickDesk, Mux, Zerostack
- Cline / Roo Code / Kilo Code, CodeWhale, Codebuff, Devin, Droid, IBM Bob, Forge, Goose, Warp, Zed, Crush, ZCode, Vercel AI Gateway

Usage is read from the SQLite, JSONL and JSON files these tools write, so no API keys are needed. The one exception is the optional Vercel AI Gateway source. Later scans reuse cached results for unchanged files. Each source is isolated: if one fails, it is skipped with a warning and the rest of the scan continues.

</details>

## Data & privacy

- **Analytics only reads.** It reads files your tools already wrote and never modifies, intercepts or proxies them. The ledger (`ledger.db`) and Workspace records live in Electron's `userData` directory.
- **Agents talk to their own providers.** A chat in Workspace or Coach & Skills uses the agent's own sign-in, and that agent sends your prompts and context (in a coaching chat, ledger results too) to its model provider, as it would in a terminal.
- **Other network traffic is small and visible.** It is limited to LiteLLM pricing and Frankfurter exchange-rate refreshes, the optional Vercel AI Gateway source, automatic update checks for Watchtower and your agents, and Watchtower's own downloads (which you can turn off), pages you open in the Task browser, the agent registry and the agents you install from it, your code host for the pull requests you view, and the `git`, `gh` and update actions you start.
- **No account, no telemetry.** The operational log stays on your machine and holds no prompts or ledger data.
- **You choose who reads the ledger.** The local MCP endpoint accepts only this computer and requires a token. Settings → Local MCP gives you the configuration to connect another client.

## FAQ

<details>
<summary><b>Do I need Git?</b></summary>

No. Any folder can be a project, and No project chats need no folder of your own. Branches, worktrees and diffs need a Git checkout, and pull request actions also need a remote on GitHub, GitLab, Bitbucket, Azure DevOps or Forgejo and a sign-in for it. GitHub also needs the `gh` CLI.

</details>

<details>
<summary><b>Do I need API keys?</b></summary>

Not for Analytics, apart from the optional Vercel AI Gateway source. Agents use the sign-in or credentials they already have.

</details>

<details>
<summary><b>Will the costs match my bill?</b></summary>

They are estimates from recorded usage. Watchtower uses the cost a provider reports when there is one, and otherwise public rates or your overrides. Subscription plans, discounts and unrecorded usage don't show. Models without a known price are flagged rather than guessed.

</details>

<details>
<summary><b>Does it see sessions I ran outside Watchtower?</b></summary>

Yes, as long as the tool's session files are in a location Watchtower can find and read.

</details>

<details>
<summary><b>How is this different from using each agent's own app?</b></summary>

Each agent's app shows only its own sessions. Watchtower runs all of them side by side with the same review tools, lets them delegate to each other, and keeps one usage ledger for every agent, including the work you did elsewhere.

</details>

## Documentation

- [**Usage guide**](docs/usage.md): shortcuts, the Workspace sidebar, Analytics sections and Settings in detail
- [**Workspace browser**](docs/workspace-browser.md): the Task browser and the agent browser tools
- [**Development guide**](docs/development.md): scripts, conventions, project layout and environment variables
- [**Architecture**](docs/architecture.md) and [**ADRs**](docs/adr): runtime ownership, contracts, the data pipeline and the agent execution model
- [**Releases**](docs/releases.md): packaging, signing and in-app updates
- [**Glossary**](CONTEXT.md): the domain language used throughout the code and docs
- [**Changelog**](CHANGELOG.md): what changed in each version

## Development

**Prerequisites:** Node.js **22+** (the ledger uses the built-in `node:sqlite`) and pnpm (the version `package.json` pins).

```bash
pnpm install
pnpm dev         # Electron app with hot reload
pnpm test        # Vitest, every workspace package
pnpm lint
```

Watchtower is an Electron app written in TypeScript on [Effect](https://effect.website), with a sandboxed React interface. Agents, scans, terminals and the SQLite ledger run in their own server process. The interface, the Electron shell and the server talk through versioned, schema-validated RPC.

The code is a pnpm workspace: the desktop shell in `apps/desktop`, the server in `apps/server` and the engine in `packages/`. The [development guide](docs/development.md) covers scripts and layout. The [architecture](docs/architecture.md) and [ADRs](docs/adr) explain the reasoning behind each boundary.

## Contributing

Bug reports, ideas and pull requests are welcome. A report from a setup we don't have is worth a lot.

- **Found a bug or have an idea?** [Open an issue](https://github.com/Pasquale-Favella/watchtower/issues/new/choose).
- **Want to write code?** Start with the [contributing guide](CONTRIBUTING.md). Adding an analytics source or an agent means writing one module and registering it.
- **Found a security problem?** Report it privately, as the [security policy](SECURITY.md) explains.

Everyone taking part follows the [code of conduct](CODE_OF_CONDUCT.md).

## License

[MIT](LICENSE)
