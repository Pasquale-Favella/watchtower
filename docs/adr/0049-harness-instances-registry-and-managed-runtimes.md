# Harness Instances, the driver registry and Managed Runtimes

Status: accepted

> **Update, 2026-12-22: Antigravity runs the user's own CLI.** Watchtower no longer downloads, updates or removes an
> Antigravity runtime. Google's CLI now includes the ACP server (`agy acp`), and Google's installer
> fetches the same releases from the same manifest Watchtower used. The sections below are edited to match.

Amends [ADR 0048](0048-harness-settings-and-maintenance.md) (one entry per Harness kind becomes Harness Instances)
and [ADR 0012](0012-local-first-privacy-manual-updates.md) (new user-initiated network paths; an API key the app
stores for Antigravity).

## Context

ADR 0048 gave every Harness kind one settings entry. Users now want several configured uses of the same agent (a
work and a personal Claude account, two Codex homes), external ACP agents that Watchtower has no detection spec
for, and Antigravity, which signs in through Google or an API key. The Providers page needs an "Add provider" flow and a per-instance page to match.

## Decision

### 1. Harness Instances keyed by an instance id

A **Harness Driver** is an integration Watchtower knows how to run: the 14 spec-backed Harness kinds, `antigravity`
and `acp-registry`. A **Harness Instance** is one configured use of a driver, keyed by an instance id
(`^[a-zA-Z][a-zA-Z0-9_-]*$`, at most 64 characters). An instance is `{ driver, displayName?, accentColor?,
enabled?, environment?, config? }`; `config` is decoded by the driver's own schema, and keys another driver owns are
dropped. Entries for drivers this build does not know are kept verbatim.

- Every driver except `acp-registry` has a **default instance** whose id equals the driver kind. It is synthesized
  and stored only once the user edits it. Removing it resets it to the synthesized default. Because its id is the
  kind, Conversations, connections and preferences recorded before instances keep routing.
- Extra instances are created through Add provider and can be deleted. `create` fails when the id is stored or is a
  default instance id.
- `enabled` unset means the driver default. Antigravity's default instance is disabled until the user enables it;
  every other driver starts enabled.
- The settings file moves to version 2 (`instances`). A version 1 file (`harnesses` keyed by kind) is decoded into
  default instances, identity fields at the top level and the rest under `config`. No field is lost. The file is
  rewritten as version 2 on the next save, not on load.
- Driver metadata the renderer needs (label, featured or more, badge, glyph, default instance, default enablement,
  known environment fields, model families, docs link) lives in one renderer-safe catalog. Each driver's config
  schema carries form annotations (control, label, description, placeholder, order, hidden, clear-when-empty,
  secret, options), so the page renders forms from the schema.

### 2. External harnesses

The `acp-registry` driver runs an ACP agent Watchtower has no spec for. It has no default instance. Its `source` is
either `registry`, an agent from the public ACP Registry by `agentId` (installed as a binary, or run through npx
or uvx), or `local`, a command the user types with its arguments and environment. Arguments follow the same NUL and
credential-option rules as Harness Connections.

### 3. New user-initiated network paths (amends ADR 0012)

Each happens only on an explicit click:

- **ACP Registry index fetch**, on a search: HTTPS only (redirects are followed by Watchtower itself, at most 5, and
  every hop must be https), cached for 5 minutes, capped in size (4 MiB) and in agents
  (512). Returned links are https or dropped.
- **Registry agent download**, on prepare: verified against the sha256 the registry declares. Without a declared
  digest only HTTPS protects it; the agent is labelled `https-only` and the UI shows that as weaker. Redirects
  follow the same https-only rule as the index. Archives that contain a symbolic link, a hard link or a special
  file are refused, and on Windows a `.cmd` or `.bat` command is refused because agents start without a shell.
- **npx and uvx installs** of registry agents into a prefix Watchtower manages under its profile, never global.
- **ACP Registry agent icons**, on display: the main window's renderer loads each registry agent's icon from
  `https://cdn.agentclientprotocol.com`, the registry's own host, which is the only origin added to the renderer
  `img-src`. Nothing is requested until registry search results or registry instances are shown, so it follows a
  user's click on Add provider or the Providers page. Icons are never fetched by main, and the other windows' policies
  do not change. The renderer only accepts credential-free https URLs on that origin; any other icon URL is dropped and an icon that fails to load falls back to a default glyph.

### 4. The Antigravity CLI, its sign-in and its API key

Watchtower launches `agy acp` from the instance's binary path, else from the first `agy` on PATH that
answers an ACP `initialize`. No version number decides: the CLI shows what it can do. The question is asked in a
throwaway profile, once per app run and again when the file changes; only a yes is remembered. The same profile is
asked for a session: a CLI that refuses it needs an account, so a session that opens for an instance proves a sign-in.
Whether an instance is signed in comes only from that connection inspection, which the picker reads too. Watchtower
never stores it. It stays unknown for an agent that opens sessions without an account. Gemini Enterprise signs
in with its own method when the CLI advertises it, else with the Google one. The Providers page shows Google's
install command and `agy update`, both from the driver catalog.
Watchtower runs neither, and it turns off the CLI's self-update in the processes it starts.

A runtime that an earlier version of Watchtower downloaded (`harnesses/antigravity-runtime` in Watchtower's profile) is
still launched when no usable CLI is on PATH, with a warning that it gets no more updates. It is never deleted
automatically. The instance profiles are separate from it, so moving to the user's CLI keeps every sign-in.

Antigravity signs in with a Google account, Gemini Enterprise, a Gemini API key or Agent Platform (Vertex AI). The
API key is a secret config field: it reaches main only on the private local write request, is encrypted at rest with
safeStorage like sensitive environment variables, is never logged and is redacted on every read and event. The
renderer can send the redaction marker back to keep it. This amends the "no API keys" stance of ADR 0012 again:
Watchtower still never requires a key; it stores one only when the user chooses that sign-in method. Sign-in flows
run in main per instance (browser with optional pasted callback, credentials, device code); tokens stay with the
Harness and the renderer never receives a secret back.

### 5. Per-instance isolation

Each Antigravity instance gets a private profile directory under Watchtower's profile, and every Antigravity process
gets its own temporary directory, created when the process starts and removed when it exits. Removing an extra
instance or resetting the default stops its sessions and deletes its profile directory. Claude and Codex instances may
set `homePath`, passed as `CLAUDE_CONFIG_DIR` or `CODEX_HOME`, so two accounts do not share a login. Other
drivers isolate through their environment variables.

### 6. Contracts

New RPC groups, app window only: `acpRegistry:*` (search, prepare, uninstall) and `harnessAuth:*` (state, start,
respond, complete, cancel, logout per instance), each with typed errors and fixed user-facing messages. The lifecycle
event `HarnessAuthChanged` (category `harnesses`, not part of the snapshot) pushes progress. Harness Maintenance rows
and lifecycle Harness rows carry the instance id beside the driver.

## Consequences

- Detection, spawn, maintenance and the picker address instances. Until per-instance runtime support lands, only
  default instances of spec-backed kinds are detected and maintained; extra instances are stored and listed.
- Losing the OS keychain makes a stored Antigravity API key undecryptable; the user enters it again.
- Watchtower now downloads and runs code it did not ship (registry agents). Each download is a user action, is verified as described above and lives under Watchtower's profile, where removing it deletes it.
- A downgrade to a build before this ADR reads a version 2 file as defaults. The file itself is not rewritten until
  that build saves.
