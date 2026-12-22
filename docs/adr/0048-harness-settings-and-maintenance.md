# Harness Settings and Harness Maintenance

Status: accepted

> **Amended by [ADR 0061](0061-background-update-downloads.md):** the app checks for its own updates every hour and
> downloads them in the background. Harness CLIs are checked every hour too, but never installed without a click.

> **Amended by [ADR 0049](0049-harness-instances-registry-and-managed-runtimes.md):** settings are kept per
> Harness Instance (several per driver, a synthesized default instance per kind), with external ACP agents,
> Antigravity and Managed Runtime installs.

Amends [ADR 0012](0012-local-first-privacy-manual-updates.md) (automatic update checks; user-set environment
variables) and [ADR 0018](0018-acp-real-harness-spec-and-progressive-selection.md) (custom models).

## Context

Watchtower drives the user's own coding-agent CLIs (Harnesses). Until now a Harness was configured only by
what detection found on PATH, and the app updated itself only on an explicit click. Users expect per-Harness
configuration, version advisories with a one-click CLI update, and a background check that says an update
exists without installing anything.

## Decision

### 1. Harness Settings live in main, labelled "Providers" in the UI

Settings > Workspace gets a **Providers** pane (pane id `harnesses`) with one entry per Harness kind. The
Analytics pane that used the `providers` id keeps the id and is relabelled **Sources**. "Providers" is a UI
label only; the domain term stays **Harness**, and a telemetry Provider is still a scan source.

Harness Settings are owned by the main process, because detection and spawn run there. They are persisted in
`<userData>/harness-settings.json`, written through a temporary file and a rename. Decoding is forward
compatible: unknown fields are ignored, an invalid field or list entry is dropped on its own, and entries for
Harness kinds this build does not know are kept verbatim on the next write. The renderer reads and writes
through the `harnessSettings:*` RPC group and is notified by the lifecycle event `HarnessSettingsChanged`.

Per kind: enabled, display name, accent colour, binary path override (with `~` expansion), launch arguments
(the same NUL and credential-option rules as Harness Connections), environment variables, custom models and
model preferences (hidden, favourites, order). One instance per kind; multiple instances or accounts, per-project
overrides, the ACP registry wizard, managed runtime installs, sign-in flows beyond the existing hints and admin
policy are out of scope.

A disabled Harness is reported with status `disabled`. It is not offered in the connection catalog or picker;
its sessions are never deleted, and a Conversation locked to it shows the Harness as unavailable.

### 2. Environment variables, and the "no API keys" stance

ADR 0012 said the app never asks for or stores keys. That remains the default: authentication is the CLI's own
stored login and `scrubEnv` still runs. Users may now set environment variables for a Harness, which can
include a key they choose to supply. Each variable has a `sensitive` flag:

- A new sensitive value travels in plaintext only on the `harnessSettings:update` write request from
  the renderer to main over the private local Electron RPC. That request never crosses a network.
- Main encrypts sensitive values at rest with Electron `safeStorage`. Logs never include them.
  Every read, update response, and lifecycle event replaces sensitive values with `{ redacted: true }`.
  The renderer can send that marker back to retain a stored value. Plain variables are shown back as entered.
- Main rejects sensitive variables with a typed error when the OS offers no real encryption, including
  Linux `basic_text`. Plain variables still work.
- variables are merged into the spawn environment after `scrubEnv`, so the user's explicit choice wins.

### 3. Automatic update checks (amends ADR 0012)

The app checks GitHub Releases through electron-updater at launch and every hour, and checks the Harness
CLIs on the same schedule, starting 15 seconds after launch. A Settings toggle, on by default, turns automatic checks off. A check never
downloads; downloading, installing and every Harness update remain explicit user actions. The update status
gains the release name, sanitized release notes and date, so the app can show what a release contains.

### 4. Latest-version lookup asks the owner of the installation

The latest version comes from whoever would install it, when that owner can say, and otherwise from the user's npm:

| Owner                    | Latest version                                  | Update                                                                                                   |
| ------------------------ | ----------------------------------------------- | -------------------------------------------------------------------------------------------------------- |
| npm                      | `npm outdated -g`                               | `npm install -g`, approving the package's install scripts (npm 12 asks for it)                           |
| pnpm, bun, Yarn          | their own `outdated` or `info`, then `npm view` | their global add; pnpm gets the exact version, because pnpm 11 can resolve `@latest` to an older release |
| Volta, Vite+             | `npm view`                                      | `volta install`, `vp i -g`                                                                               |
| mise                     | `mise latest`                                   | `mise upgrade`, only for an active `latest` install                                                      |
| Homebrew                 | `brew info`                                     | `brew upgrade`                                                                                           |
| Claude Code native       | the release channel (below)                     | `claude update`                                                                                          |
| Codex native             | the release channel (below)                     | `codex update`                                                                                           |
| OpenCode native          | `npm view`                                      | `opencode upgrade --method curl`                                                                         |
| Chocolatey (Claude Code) | `choco search`                                  | manual command                                                                                           |

Everything else (unknown ownership, WinGet, Nix, MacPorts, a mise or Vite+ setup an upgrade would not reach, ACP
servers bundled inside Watchtower) gets no one-click update. The UI gives the reason, and the manual command when
one is known.

**Two direct requests.** The native Claude Code and Codex updaters have no check mode, so Watchtower reads the release
channel each one installs from:

- `https://downloads.claude.ai/claude-code-releases/<channel>`, where the channel is `autoUpdatesChannel` (`latest` or
  `stable`) from the user's Claude Code settings or managed settings;
- `https://releases.openai.com/codex/channels/latest`.

Each is a plain GET made only when that native installation is being checked or updated. It sends no version, path,
identifier or trace header; the host sees ordinary connection metadata. It has 4 seconds, follows no redirect, and
accepts only the exact version format. Any failure means "unknown", never an error. Turning automatic checks off leaves
these requests to the checks and updates the user starts. Watchtower fetches no package registry itself: those lookups
go through the user's npm, with its registry, proxy and sign-in settings.

Further rules:

- An updater runs against the home that owns the installation (`CODEX_HOME`, `HOME`, `BUN_INSTALL`, `VOLTA_HOME`), which
  can differ from the default one.
- `brew info` reads local metadata. A check the user starts runs `brew update --auto-update` first, once per Homebrew and
  for at most 60 seconds, unless Homebrew reports `HOMEBREW_NO_AUTO_UPDATE`. Automatic checks never do.
- OpenCode 1.x and 2.x are separate packages, and 2.x converts the shared data in place. A 1.x installation is only
  offered 1.x releases.
- A found version is reused for an hour and a missing one for a minute. When a later lookup fails, the last known
  version stays, so an offered update does not vanish. Checks that run together share a lookup.

### 5. Custom models (amends ADR 0018)

Live discovery through the ACP handshake stays authoritative. A user may add custom model slugs for a Harness;
the picker merges them as custom entries, and applies hidden, favourite and order preferences to the discovered
list. A custom slug the agent rejects fails at run time like any other model choice.

### 6. Harness update runner constraints

- Single flight per Harness kind, and a lock per installation: kinds sharing one package-manager prefix update
  one after another.
- Wait for in-flight Agent Sessions of that kind to go idle, and hold new sessions of that kind while the update
  runs.
- After taking the lock, resolve ownership again; fail with "installation changed" when it differs.
- Check first and finish as `unchanged` ("Already up to date") when there is nothing to do.
- 30-minute timeout and no stdin. On Windows, package-manager `.cmd`/`.bat` shims cannot be spawned
  directly; the runner launches them through `cmd.exe` with fixed, escaped arguments and never passes
  user-typed text to a shell.
- Output is capped at 10 kB, path-redacted and sanitized; the renderer receives a fixed message per outcome plus
  that tail.
- Afterwards re-probe the Harness and verify the new version.
- States: `queued`, `running`, `succeeded`, `failed`, `unchanged`, pushed with `HarnessMaintenanceChanged`.

## Consequences

- Detection, the connection catalog and spawn read Harness Settings from one main-owned service.
- Losing the OS keychain makes stored sensitive values undecryptable. The user re-enters them.
- Running a package manager on the user's behalf is new: it is always an explicit click, only for installations
  Watchtower can attribute, and it never runs while a session of that Harness is active.
- Background checks reach GitHub (app), the user's package manager registries (via their own CLIs) and, for native
  Claude Code and Codex installs, the two release channels of §4, every hour unless the toggle is off.
- The release channels and the npm split of OpenCode are vendor formats without a promise of stability. When one
  changes, that Harness goes back to an unknown latest version.
