# Plan: Providers settings, harness maintenance and app updates

Branch `feat/harness-providers-settings` (worktree `C:/Users/P.Favella/.claude/worktrees/watchtower/providers`), based on `feat/178-agent-workspace` @ 81eee02.

## User decisions (2026-11-24)

1. **Settings > Workspace > "Providers"** pane (id `harnesses`, label "Providers") gives per-Harness configuration. The existing Analytics pane keeps id `providers` but is relabelled **"Sources"**. Domain term stays **Harness** (CONTEXT.md); "Providers" is a UI label only.
2. **Automatic update checks**: automatic _check_ at launch and every 4 h for the app (GitHub Releases via electron-updater) and for harness CLIs, with a Settings toggle (default on) to turn automatic checks off. Download, install and harness updates remain explicit user actions. Amends ADR 0012.
3. **Harness latest-version lookup uses only the user's own CLIs** (npm/pnpm/bun/yarn global outdated, brew info, native self-updaters such as `claude update`). No app-owned HTTP request (no registry.npmjs.org fetch). Manual-only installs (unknown ownership, WinGet/Chocolatey/Nix/MacPorts, bundled ACP servers that ship inside Watchtower) get no one-click update — show the manual hint instead.
4. **Sidebar footer**: a simple Settings button plus an Update button (app update + harness updates, "update everything" confirm), a release-notes popover/dialog showing what the release contains, and a transient harness-update progress pill.
5. Commits: NO Claude co-author trailers or PR footers.

## Feature scope

Per Harness kind (one instance per kind; multi-instance/multi-account is a follow-up):

- F2 enable/disable (disabled → row status `disabled`, not detected-as-available, not in connection catalog/picker; sessions are never deleted; a Conversation locked to it shows unavailable).
- F4 binary path override (+ `~` expansion, validated) and launch args (reuse the NUL/credential-looking-arg rejection in `src/shared/schemas/harness-connections.ts`).
- F5 environment variables: name `^[A-Za-z_][A-Za-z0-9_]*$`; a per-variable `sensitive` flag stores the value encrypted with Electron `safeStorage` in main, returned to the renderer **redacted** only; values never logged, never cross RPC raw. Merged into spawn env after `scrubEnv`.
- F6 display name + accent colour (shown in picker rail / settings list).
- F7 status/version/auth/health display (from the lifecycle `harnesses` channel + inspection), last checked.
- F8 refresh / re-probe (re-detect PATH, bust `loadConnectionCatalog` cache, re-inspect).
- F12 version advisory + one-click update + "Update all" + copy manual command.
- F13 models: hide/show, favourites, order, custom models (custom slugs merged into the picker as `isCustom`; live discovery stays authoritative — ADR 0018 amended by the new ADR).
- F9 background health/update-check toggle (the auto-check switch above).
  Out of scope (record as follow-ups): multi-instance, per-project overrides (F3), ACP registry wizard (F15), managed runtime install (F11), auth sign-in flows beyond the existing hints (F10), managed admin policy (F16).

## Architecture rules (all slices)

- Read `node_modules/effect/AGENTS.md`, `docs/agents/effect.md`, `docs/agents/domain.md`, `CONTEXT.md`, ADRs 0012, 0018, 0030, 0032, 0034, 0036, 0037, 0038 before coding.
- Effect 4: `Context.Service` + `Layer`, ids `'watchtower/...'`, ports in `src/core/ports`, impls in `src/infrastructure`/`src/platform`; core never imports infra/platform/renderer. `Effect.fn('Name')`, typed `Schema.TaggedError`s, `Scope`/`FiberHandle` for background work, no `setTimeout` in Effect code.
- Effect Schema only (no Zod). Contracts in `src/shared/schemas` + `src/shared/rpc/<group>.ts`, merged in `src/shared/rpc/application.ts`; main handlers `src/platform/electron/main/rpc/*-handlers.ts` registered in `handlers.ts`; check the per-window capability allowlist (`main/rpc/electron.ts`, `preload/rpc.ts`).
- Harness settings are **main-owned** (userData JSON file, `shell-preferences.ts` pattern) because detection and spawn run in main. Renderer reads/writes via RPC; renderer components use feature store hooks only (ADR 0036, lint-enforced).
- Renderer-safe contracts never carry raw env values or credentials. Subprocess output from package managers is capped and sanitized before it reaches the renderer (fixed messages per error code + capped, path-redacted tail only).
- Tests: vitest in `tests/` (mirror exemplars named in each brief), Playwright in `e2e/`.
- Worktree warning: `node_modules` is a junction to the main checkout. Never `rm -rf`/`git worktree remove` the worktree, never `npm install`/`npm ci` in it.

## Waves

| Wave | Slice                                                                                                                       | Owner model   | Status                                                             |
| ---- | --------------------------------------------------------------------------------------------------------------------------- | ------------- | ------------------------------------------------------------------ |
| 0    | S0 contracts, persistence service, RPC group skeletons, ADR 0048, CONTEXT terms                                             | opus (medium) | done (e08987d)                                                     |
| 1    | S1 runtime application of settings (detect/catalog/spawn/custom models)                                                     | codex         | done (e8c9f5c)                                                     |
| 1    | S2 harness maintenance backend (version, ownership, latest, update runner)                                                  | opus (medium) | done (da3cebb, 7c465c6)                                            |
| 1    | S3 app-update backend (release notes, launch+4h checks, toggle)                                                             | sonnet (high) | done (f0446de)                                                     |
| 1    | S4 Settings Providers pane UI + Sources relabel                                                                             | sonnet (high) | done (9c49deb)                                                     |
| 1    | S5 model picker honours hidden/favourite/order/custom                                                                       | sonnet (high) | done (8dcf393)                                                     |
| 2    | S6 sidebar footer: Settings button, Update button, release notes, update-everything, harness pill; Updates section in About | sonnet (high) | done (26ee952)                                                     |
| 2    | S7 docs (usage guide) + e2e for Providers pane & sidebar update                                                             | haiku (high)  | done (e2e/providers-settings.spec.ts, e2e/sidebar-updates.spec.ts) |
| R    | review (codex) + simplifier (sonnet) per wave                                                                               | —             | done (c312e93, 96205d9, 7f9f527)                                   |

## S0 contract notes

Wave-1 slices code against these names. Imports use the `@/` alias.

**Shared schemas**

- `src/shared/schemas/harness-settings.ts`: `HARNESS_KINDS`, `harnessKindSchema`, `HarnessKind`;
  `storedHarnessSettingsSchema` / `StoredHarnessSettings` (main only), `storedHarnessKindSettingsSchema` /
  `StoredHarnessKindSettings`; `harnessSettingsViewSchema` / `HarnessSettingsView` (renderer, has
  `encryptionAvailable`), `harnessKindSettingsViewSchema` / `HarnessKindSettingsView`;
  `harnessSettingsPatchSchema` / `HarnessSettingsPatch` (`set-enabled`, `set-runtime`, `set-identity`,
  `set-environment`, `set-custom-models`, `set-model-preferences` {hidden, favorites, order}, `reset`,
  `set-automatic-update-checks`; `null` / `[]` clears); `HarnessCustomModel`; `HARNESS_REDACTED_VALUE`;
  `decodeHarnessSettingsFile`, `toHarnessSettingsView`, `DEFAULT_HARNESS_SETTINGS`, `HARNESS_SETTINGS_LIMITS`.
  Field defaults when absent: enabled, spec display name, PATH lookup, no args/env/custom models.
- `src/shared/schemas/harness-maintenance.ts`: `harnessInstallationOwnershipSchema`,
  `harnessVersionAdvisorySchema` / `HarnessVersionAdvisory` {status, ownership, currentVersion, latestVersion,
  updateCommand, canUpdate, manualReason?}, `harnessUpdateStateSchema` / `HarnessUpdateState`,
  `harnessMaintenanceRowSchema` / `HarnessMaintenanceRow` {kind, advisory, updateState | null, checkedAt},
  `harnessMaintenanceRowsSchema` / `HarnessMaintenanceRows`, `HARNESS_UPDATE_OUTPUT_LIMIT` (10 000).
- `src/shared/schemas/updates.ts`: `UpdateStatus` gains `releaseName`, `releaseNotes`, `releaseDate`,
  `checkedAt` (all `string | null`, missing decodes to null). S3 populates them.

**Ports and main services**

- `src/core/ports/harness-settings.ts`: `HarnessSettingsStore` (`get`, `view`, `apply(patch)`, `changes`
  Stream, `resolvedEnvironment(kind)` → decrypted `Record<string, string>`), `HarnessSettingsError` codes
  `encryption-unavailable | encryption-failed | decryption-failed | missing-secret | invalid-settings | persist-failed`.
- `src/core/ports/secret-cipher.ts`: `SecretCipher` (`isAvailable`, `encrypt`, `decrypt`),
  `SecretCipher.unavailable`, `SecretCipherError`. Electron impl: `electronSecretCipherLayer()` in
  `src/platform/electron/main/electron-secret-cipher.ts`.
- `src/core/ports/harness-maintenance-events.ts`: `HarnessMaintenanceEvents.publish(rows)` → lifecycle
  `HarnessMaintenanceChanged`. S2 calls it after every advisory/update-state change.
- `src/platform/electron/main/harness-settings-store.ts`: `harnessSettingsStoreLayer({ persistence, onChange? })`,
  `harnessSettingsFilePersistence(file)`, `harnessSettingsMemoryPersistence()`, `harnessSettingsMemoryLayer()`.
- `main-runtime.ts`: `MainServices` now includes `HarnessSettingsStore` and `HarnessMaintenanceEvents`;
  `MainRuntimeOptions.harnessSettings?` and `onHarnessMaintenanceChange?` (index.ts passes the userData file
  store + safeStorage and the lifecycle publisher). S1 reads `HarnessSettingsStore` inside `makeMainLive`.

**RPC**

- `src/shared/rpc/harness-settings.ts`: `HarnessSettingsRpcGroup` (`harnessSettings:get`, `:update`,
  `:refresh`), `HarnessSettingsRpcError`, `harnessSettingsRpcMessages`. Handlers:
  `harnessSettingsHandlers({ refresh? })` in `src/platform/electron/main/rpc/harness-settings-handlers.ts`
  (refresh defaults to `HarnessSnapshot.refresh`; S1 passes a refresh that also busts the catalog).
- `src/shared/rpc/harness-maintenance.ts`: `HarnessMaintenanceRpcGroup` (`harnessMaintenance:list`,
  `:check` {kind?}, `:update` {kind}), `HarnessMaintenanceRpcError` codes
  `unavailable | not-detected | not-updatable | busy | check-failed | update-failed`,
  `harnessMaintenanceRpcMessages`. Placeholder `harnessMaintenanceHandlers()` in
  `src/platform/electron/main/rpc/harness-maintenance-handlers.ts` — S2 owns and replaces it.
- Both groups are merged into `ApplicationRpcGroup` (app window only) and registered in `index.ts`.
- Lifecycle: `HarnessSettingsChanged { settings }` and `HarnessMaintenanceChanged { rows }`, app role,
  category `harnesses`, not part of the snapshot (windows re-read over RPC).

**Renderer**

- `src/renderer/features/settings/harness-settings-atoms.ts`: `harnessSettingsQuery`, `updateHarnessSettingsAtom`,
  `refreshHarnessesAtom`, `harnessSettingsChangedAtom`, `HARNESS_SETTINGS_REQUEST`.
- `src/renderer/features/settings/harness-maintenance-atoms.ts`: `harnessMaintenanceQuery`,
  `checkHarnessVersionsAtom`, `updateHarnessAtom`, `harnessMaintenanceChangedAtom`.
- `use-settings-store.ts`: `useHarnessSettingsStore()` → `{ settings, update(patch), refresh() }`;
  `useHarnessMaintenanceStore()` → `{ rows, check({ kind? }), update({ kind }) }`. Commands resolve
  `{ ok: true, ... } | { ok: false, message }`.
- `src/renderer/features/workspace/harness-preferences-hooks.ts`: `useHarnessModelPreferences(kind)` →
  `{ hidden, favorites, order, customModels }`, `useHarnessSettingsView()`, `selectHarnessModelPreferences`.

## Phase B: Harness Instances, Add provider, ACP agents and Antigravity (2026-11-25)

The user wants the Providers page to work with provider instances: several per driver, an "Add provider" wizard
with featured and more drivers, ACP Registry search, local ACP agents, and full Antigravity support including a
managed runtime install. Decisions are recorded in ADR 0049 (amends ADR 0048 and ADR 0012).

### Decisions

1. **Harness Instances** keyed by an instance id (`^[a-zA-Z][a-zA-Z0-9_-]*# Plan: Providers settings, harness maintenance and app updates

Branch `feat/harness-providers-settings` (worktree `C:/Users/P.Favella/.claude/worktrees/watchtower/providers`), based on `feat/178-agent-workspace` @ 81eee02.

## User decisions (2026-11-24)

1. **Settings > Workspace > "Providers"** pane (id `harnesses`, label "Providers") gives per-Harness configuration. The existing Analytics pane keeps id `providers` but is relabelled **"Sources"**. Domain term stays **Harness** (CONTEXT.md); "Providers" is a UI label only.
2. **Automatic update checks**: automatic _check_ at launch and every 4 h for the app (GitHub Releases via electron-updater) and for harness CLIs, with a Settings toggle (default on) to turn automatic checks off. Download, install and harness updates remain explicit user actions. Amends ADR 0012.
3. **Harness latest-version lookup uses only the user's own CLIs** (npm/pnpm/bun/yarn global outdated, brew info, native self-updaters such as `claude update`). No app-owned HTTP request (no registry.npmjs.org fetch). Manual-only installs (unknown ownership, WinGet/Chocolatey/Nix/MacPorts, bundled ACP servers that ship inside Watchtower) get no one-click update — show the manual hint instead.
4. **Sidebar footer**: a simple Settings button plus an Update button (app update + harness updates, "update everything" confirm), a release-notes popover/dialog showing what the release contains, and a transient harness-update progress pill.
5. Commits: NO Claude co-author trailers or PR footers.

## Feature scope

Per Harness kind (one instance per kind; multi-instance/multi-account is a follow-up):

- F2 enable/disable (disabled → row status `disabled`, not detected-as-available, not in connection catalog/picker; sessions are never deleted; a Conversation locked to it shows unavailable).
- F4 binary path override (+ `~` expansion, validated) and launch args (reuse the NUL/credential-looking-arg rejection in `src/shared/schemas/harness-connections.ts`).
- F5 environment variables: name `^[A-Za-z_][A-Za-z0-9_]*$`; a per-variable `sensitive` flag stores the value encrypted with Electron `safeStorage` in main, returned to the renderer **redacted** only; values never logged, never cross RPC raw. Merged into spawn env after `scrubEnv`.
- F6 display name + accent colour (shown in picker rail / settings list).
- F7 status/version/auth/health display (from the lifecycle `harnesses` channel + inspection), last checked.
- F8 refresh / re-probe (re-detect PATH, bust `loadConnectionCatalog` cache, re-inspect).
- F12 version advisory + one-click update + "Update all" + copy manual command.
- F13 models: hide/show, favourites, order, custom models (custom slugs merged into the picker as `isCustom`; live discovery stays authoritative — ADR 0018 amended by the new ADR).
- F9 background health/update-check toggle (the auto-check switch above).
  Out of scope (record as follow-ups): multi-instance, per-project overrides (F3), ACP registry wizard (F15), managed runtime install (F11), auth sign-in flows beyond the existing hints (F10), managed admin policy (F16).

## Architecture rules (all slices)

- Read `node_modules/effect/AGENTS.md`, `docs/agents/effect.md`, `docs/agents/domain.md`, `CONTEXT.md`, ADRs 0012, 0018, 0030, 0032, 0034, 0036, 0037, 0038 before coding.
- Effect 4: `Context.Service` + `Layer`, ids `'watchtower/...'`, ports in `src/core/ports`, impls in `src/infrastructure`/`src/platform`; core never imports infra/platform/renderer. `Effect.fn('Name')`, typed `Schema.TaggedError`s, `Scope`/`FiberHandle` for background work, no `setTimeout` in Effect code.
- Effect Schema only (no Zod). Contracts in `src/shared/schemas` + `src/shared/rpc/<group>.ts`, merged in `src/shared/rpc/application.ts`; main handlers `src/platform/electron/main/rpc/*-handlers.ts` registered in `handlers.ts`; check the per-window capability allowlist (`main/rpc/electron.ts`, `preload/rpc.ts`).
- Harness settings are **main-owned** (userData JSON file, `shell-preferences.ts` pattern) because detection and spawn run in main. Renderer reads/writes via RPC; renderer components use feature store hooks only (ADR 0036, lint-enforced).
- Renderer-safe contracts never carry raw env values or credentials. Subprocess output from package managers is capped and sanitized before it reaches the renderer (fixed messages per error code + capped, path-redacted tail only).
- Tests: vitest in `tests/` (mirror exemplars named in each brief), Playwright in `e2e/`.
- Worktree warning: `node_modules` is a junction to the main checkout. Never `rm -rf`/`git worktree remove` the worktree, never `npm install`/`npm ci` in it.

## Waves

| Wave | Slice                                                                                                                       | Owner model   | Status                                                             |
| ---- | --------------------------------------------------------------------------------------------------------------------------- | ------------- | ------------------------------------------------------------------ |
| 0    | S0 contracts, persistence service, RPC group skeletons, ADR 0048, CONTEXT terms                                             | opus (medium) | done (e08987d)                                                     |
| 1    | S1 runtime application of settings (detect/catalog/spawn/custom models)                                                     | codex         | done (e8c9f5c)                                                     |
| 1    | S2 harness maintenance backend (version, ownership, latest, update runner)                                                  | opus (medium) | done (da3cebb, 7c465c6)                                            |
| 1    | S3 app-update backend (release notes, launch+4h checks, toggle)                                                             | sonnet (high) | done (f0446de)                                                     |
| 1    | S4 Settings Providers pane UI + Sources relabel                                                                             | sonnet (high) | done (9c49deb)                                                     |
| 1    | S5 model picker honours hidden/favourite/order/custom                                                                       | sonnet (high) | done (8dcf393)                                                     |
| 2    | S6 sidebar footer: Settings button, Update button, release notes, update-everything, harness pill; Updates section in About | sonnet (high) | done (26ee952)                                                     |
| 2    | S7 docs (usage guide) + e2e for Providers pane & sidebar update                                                             | haiku (high)  | done (e2e/providers-settings.spec.ts, e2e/sidebar-updates.spec.ts) |
| R    | review (codex) + simplifier (sonnet) per wave                                                                               | —             | done (c312e93, 96205d9, 7f9f527)                                   |

## S0 contract notes

Wave-1 slices code against these names. Imports use the `@/` alias.

**Shared schemas**

- `src/shared/schemas/harness-settings.ts`: `HARNESS_KINDS`, `harnessKindSchema`, `HarnessKind`;
  `storedHarnessSettingsSchema` / `StoredHarnessSettings` (main only), `storedHarnessKindSettingsSchema` /
  `StoredHarnessKindSettings`; `harnessSettingsViewSchema` / `HarnessSettingsView` (renderer, has
  `encryptionAvailable`), `harnessKindSettingsViewSchema` / `HarnessKindSettingsView`;
  `harnessSettingsPatchSchema` / `HarnessSettingsPatch` (`set-enabled`, `set-runtime`, `set-identity`,
  `set-environment`, `set-custom-models`, `set-model-preferences` {hidden, favorites, order}, `reset`,
  `set-automatic-update-checks`; `null` / `[]` clears); `HarnessCustomModel`; `HARNESS_REDACTED_VALUE`;
  `decodeHarnessSettingsFile`, `toHarnessSettingsView`, `DEFAULT_HARNESS_SETTINGS`, `HARNESS_SETTINGS_LIMITS`.
  Field defaults when absent: enabled, spec display name, PATH lookup, no args/env/custom models.
- `src/shared/schemas/harness-maintenance.ts`: `harnessInstallationOwnershipSchema`,
  `harnessVersionAdvisorySchema` / `HarnessVersionAdvisory` {status, ownership, currentVersion, latestVersion,
  updateCommand, canUpdate, manualReason?}, `harnessUpdateStateSchema` / `HarnessUpdateState`,
  `harnessMaintenanceRowSchema` / `HarnessMaintenanceRow` {kind, advisory, updateState | null, checkedAt},
  `harnessMaintenanceRowsSchema` / `HarnessMaintenanceRows`, `HARNESS_UPDATE_OUTPUT_LIMIT` (10 000).
- `src/shared/schemas/updates.ts`: `UpdateStatus` gains `releaseName`, `releaseNotes`, `releaseDate`,
  `checkedAt` (all `string | null`, missing decodes to null). S3 populates them.

**Ports and main services**

- `src/core/ports/harness-settings.ts`: `HarnessSettingsStore` (`get`, `view`, `apply(patch)`, `changes`
  Stream, `resolvedEnvironment(kind)` → decrypted `Record<string, string>`), `HarnessSettingsError` codes
  `encryption-unavailable | encryption-failed | decryption-failed | missing-secret | invalid-settings | persist-failed`.
- `src/core/ports/secret-cipher.ts`: `SecretCipher` (`isAvailable`, `encrypt`, `decrypt`),
  `SecretCipher.unavailable`, `SecretCipherError`. Electron impl: `electronSecretCipherLayer()` in
  `src/platform/electron/main/electron-secret-cipher.ts`.
- `src/core/ports/harness-maintenance-events.ts`: `HarnessMaintenanceEvents.publish(rows)` → lifecycle
  `HarnessMaintenanceChanged`. S2 calls it after every advisory/update-state change.
- `src/platform/electron/main/harness-settings-store.ts`: `harnessSettingsStoreLayer({ persistence, onChange? })`,
  `harnessSettingsFilePersistence(file)`, `harnessSettingsMemoryPersistence()`, `harnessSettingsMemoryLayer()`.
- `main-runtime.ts`: `MainServices` now includes `HarnessSettingsStore` and `HarnessMaintenanceEvents`;
  `MainRuntimeOptions.harnessSettings?` and `onHarnessMaintenanceChange?` (index.ts passes the userData file
  store + safeStorage and the lifecycle publisher). S1 reads `HarnessSettingsStore` inside `makeMainLive`.

**RPC**

- `src/shared/rpc/harness-settings.ts`: `HarnessSettingsRpcGroup` (`harnessSettings:get`, `:update`,
  `:refresh`), `HarnessSettingsRpcError`, `harnessSettingsRpcMessages`. Handlers:
  `harnessSettingsHandlers({ refresh? })` in `src/platform/electron/main/rpc/harness-settings-handlers.ts`
  (refresh defaults to `HarnessSnapshot.refresh`; S1 passes a refresh that also busts the catalog).
- `src/shared/rpc/harness-maintenance.ts`: `HarnessMaintenanceRpcGroup` (`harnessMaintenance:list`,
  `:check` {kind?}, `:update` {kind}), `HarnessMaintenanceRpcError` codes
  `unavailable | not-detected | not-updatable | busy | check-failed | update-failed`,
  `harnessMaintenanceRpcMessages`. Placeholder `harnessMaintenanceHandlers()` in
  `src/platform/electron/main/rpc/harness-maintenance-handlers.ts` — S2 owns and replaces it.
- Both groups are merged into `ApplicationRpcGroup` (app window only) and registered in `index.ts`.
- Lifecycle: `HarnessSettingsChanged { settings }` and `HarnessMaintenanceChanged { rows }`, app role,
  category `harnesses`, not part of the snapshot (windows re-read over RPC).

**Renderer**

- `src/renderer/features/settings/harness-settings-atoms.ts`: `harnessSettingsQuery`, `updateHarnessSettingsAtom`,
  `refreshHarnessesAtom`, `harnessSettingsChangedAtom`, `HARNESS_SETTINGS_REQUEST`.
- `src/renderer/features/settings/harness-maintenance-atoms.ts`: `harnessMaintenanceQuery`,
  `checkHarnessVersionsAtom`, `updateHarnessAtom`, `harnessMaintenanceChangedAtom`.
- `use-settings-store.ts`: `useHarnessSettingsStore()` → `{ settings, update(patch), refresh() }`;
  `useHarnessMaintenanceStore()` → `{ rows, check({ kind? }), update({ kind }) }`. Commands resolve
  `{ ok: true, ... } | { ok: false, message }`.
- `src/renderer/features/workspace/harness-preferences-hooks.ts`: `useHarnessModelPreferences(kind)` →
  `{ hidden, favorites, order, customModels }`, `useHarnessSettingsView()`, `selectHarnessModelPreferences`.
  , max 64). Each built-in driver has a
  default instance whose id equals the driver kind, synthesized and not stored until edited. Reset = remove the
  stored entry. Extra instances are created through Add provider and can be deleted. Antigravity's default
  instance is disabled until enabled.

2. **External harnesses**: the `acp-registry` driver (no default instance) with `source: registry | local`. Local =
   a user-typed command plus args and env.
3. **New user-initiated network paths**: ACP Registry index fetch (https only, cached 5 min, 4 MiB and 512-agent
   caps), registry agent downloads (sha256 when declared, otherwise https only and labelled weaker), npx/uvx installs
   into a managed prefix, the Antigravity manifest and download (strict URL-prefix check, SHA-512, ACP handshake
   verification). Each only on an explicit click, except the Antigravity manifest check, which follows the automatic
   update check toggle.
4. **Antigravity auth methods**: Google account, Gemini Enterprise, Gemini API key, Agent Platform (Vertex). The API
   key is stored encrypted like sensitive env vars and never shown back.
5. **Per-instance isolation**: a private profile dir per Antigravity instance; Claude/Codex `homePath` passed as
   `CLAUDE_CONFIG_DIR` / `CODEX_HOME`.
6. **Migration**: a version 1 file is decoded into default instances (id = kind) and written as version 2 on the
   next save. Unknown drivers and invalid ids are kept verbatim.

### Slices

| Wave | Slice          | Scope                                                                                                                                                                                                                          | Status  |
| ---- | -------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | ------- |
| B0   | Contracts      | Instance model, driver catalog, per-driver config schemas, store, migration, new RPC groups and lifecycle events, placeholder handlers, renderer atoms and hooks, ADR 0049, CONTEXT terms                                      | done    |
| B1   | B1-runtime     | Per-instance detection, catalog and spawn: extra instances of spec-backed kinds, `homePath` → `CLAUDE_CONFIG_DIR`/`CODEX_HOME`, `resolvedSecretConfig`, maintenance rows per instance, `acp-registry` local and registry spawn | pending |
| B1   | B1-registry    | ACP Registry service: index fetch and cache, search, prepare (binary sha256, npx/uvx managed prefix), uninstall; replaces `acp-registry-handlers.ts`                                                                           | pending |
| B1   | B1-antigravity | Antigravity driver and Managed Runtime (manifest, download, SHA-512, ACP handshake, profile dir), sign-in flows per instance; replaces `harness-install-handlers.ts` and `harness-auth-handlers.ts`                            | pending |
| B1   | B1-page        | Providers page: instance list grouped by driver, per-instance page with schema-driven config form, environment, models, maintenance, install and sign-in panels                                                                | pending |
| B1   | B1-wizard      | Add provider dialog: featured and more drivers, instance label and id (`deriveAvailableInstanceId`), ACP Registry search and prepare, local ACP command                                                                        | pending |

### B0 contract notes

Imports use the `@/` alias.

**Driver catalog** — `src/shared/schemas/harness-drivers.ts` (renderer-safe):
`HARNESS_KINDS`, `harnessKindSchema`, `HarnessKind`, `isHarnessKind`; `HARNESS_DRIVERS`, `harnessDriverSchema`,
`HarnessDriver`, `isHarnessDriver`; `harnessInstanceIdSchema`, `HarnessInstanceId` (plain string),
`HARNESS_INSTANCE_ID_PATTERN`, `HARNESS_INSTANCE_ID_MAX_LENGTH`; `HarnessDriverInfo` {driver, label, featured,
badgeLabel?, iconId, hasDefaultInstance, defaultEnabled, environmentFields?, modelFamilies?, docsUrl?,
acpRegistryAgentIds?}, `HarnessEnvironmentField`; `HARNESS_DRIVER_CATALOG`, `harnessDriverInfo(driver)`,
`FEATURED_HARNESS_DRIVERS`, `MORE_HARNESS_DRIVERS`, `DEFAULT_INSTANCE_DRIVERS`; `defaultInstanceIdForDriver`,
`isDefaultInstanceId`, `validateInstanceId` (null or a fixed message), `deriveInstanceId(driver, label)`,
`deriveAvailableInstanceId(driver, label, existing)`, `resolveInstanceEnabled({driver, enabled?})`.

**Driver config** — `src/shared/schemas/harness-driver-config.ts`:
`HARNESS_SETTINGS_LIMITS`; form annotation types `HarnessSettingsFormControl` (text | password | select | switch |
textarea | args), `HarnessSettingsFormAnnotation` {control, label, description?, placeholder?, order, hidden?,
clearWhenEmpty?, secret?, options?}, `HarnessConfigFormField`; the `harnessSettingsForm` key annotation;
`harnessConfigFields(secret)`, `storedHarnessInstanceConfigSchema` / `StoredHarnessInstanceConfig`,
`harnessInstanceConfigViewSchema` / `HarnessInstanceConfigView`, `harnessInstanceConfigInputSchema` /
`HarnessInstanceConfigInput`, `HarnessConfigKey`; per-driver form schemas `claudeConfigSchema`,
`codexConfigSchema`, `antigravityConfigSchema`, `acpRegistryConfigSchema`, `HARNESS_DRIVER_CONFIG_SCHEMAS`;
`harnessConfigFormFields(driver)`, `harnessConfigKeys(driver)`, `harnessSecretConfigKeys(driver)`,
`pickHarnessDriverConfig(driver, config)`; `ANTIGRAVITY_AUTH_METHODS`, `antigravityAuthMethodSchema`,
`DEFAULT_ANTIGRAVITY_AUTH_METHOD`; `ACP_AGENT_SOURCES`, `acpAgentSourceSchema`, `ACP_DISTRIBUTION_PREFERENCES`,
`acpDistributionPreferenceSchema`, `acpRegistryAgentIdSchema`; primitives (`harnessBinaryPathSchema`,
`harnessLaunchArgsSchema`, `harnessCustomModelSchema`, `harnessEncryptedValueSchema`, `harnessRedactedValueSchema`,
`HARNESS_REDACTED_VALUE`, `harnessSecretInputSchema`, …). Config keys: `binaryPath`, `launchArgs` (every CLI driver),
`homePath` (claude, codex), `authMethod`, `apiKey` (secret), `gcpProject`, `gcpLocation` (antigravity), `source`,
`agentId`, `commandPath`, `commandArgs`, `authMethodId`, `distribution` (acp-registry), `customModels`,
`hiddenModels`, `favoriteModels`, `modelOrder` (all drivers).

**Settings** — `src/shared/schemas/harness-settings.ts` (re-exports the kind and primitive names above):
`storedHarnessInstanceSchema` / `StoredHarnessInstance` (main only), `harnessInstanceViewSchema` /
`HarnessInstanceView`, `harnessInstanceConfigSchema` / `HarnessInstanceConfig` (write input);
`storedHarnessSettingsSchema` / `StoredHarnessSettings` {automaticUpdateChecks, instances}; `harnessSettingsViewSchema`
/ `HarnessSettingsView` {automaticUpdateChecks, encryptionAvailable, instances} (stored instances only);
`harnessSettingsMutationSchema` / `HarnessSettingsMutation`: `create` | `upsert` | `remove` {instanceId, instance?},
`set-enabled` | `set-runtime` | `set-identity` | `set-environment` | `set-custom-models` | `set-model-preferences`
{instanceId, …}, `set-automatic-update-checks`; `HarnessInstanceEntry`, `listHarnessInstances(instances)`,
`findHarnessInstance(instances, id)`, `harnessInstanceModelPreferences(instance)`; `decodeHarnessSettingsFile`
(→ {settings, unknownInstances, migrated}), `HARNESS_SETTINGS_FILE_VERSION` (2), `toHarnessInstanceView`,
`toHarnessSettingsView`, `DEFAULT_HARNESS_SETTINGS`.

**Store** — `src/core/ports/harness-settings.ts`: `HarnessSettingsStore` {`get`, `instances`, `view`,
`apply(mutation)`, `changes`, `resolvedEnvironment(instanceId)`, `resolvedSecretConfig(instanceId)`};
`HarnessSettingsError` codes add `duplicate-instance` and `unknown-instance`. Implementation unchanged in name:
`src/platform/electron/main/harness-settings-store.ts`. Runtime helper for spec-backed default instances:
`harnessKindSettings(instances, kind)` in `src/infrastructure/agent-harnesses/runtime-settings.ts`.

**RPC and events**

- `src/shared/rpc/harness-settings.ts`: `harnessSettings:update` takes a `HarnessSettingsMutation`; error codes add
  `duplicate-instance`, `unknown-instance`.
- `src/shared/rpc/harness-maintenance.ts`: `harnessMaintenance:check` {instanceId?}, `:update` {instanceId}; rows
  (`src/shared/schemas/harness-maintenance.ts`) are {instanceId, driver, advisory, updateState, checkedAt}. Only
  default instances of spec-backed kinds have rows today; other ids answer `not-detected`.
- `src/shared/schemas/acp-registry.ts` + `src/shared/rpc/acp-registry.ts`: `AcpRegistryRpcGroup`
  (`acpRegistry:search` {query, limit?} → {agents}, `acpRegistry:prepare` {agentId, distribution?} → prepared agent,
  `acpRegistry:uninstall` {agentId} → {agentId, removed}), `AcpRegistryRpcError`, `acpRegistryRpcMessages`,
  `ACP_REGISTRY_LIMITS`, `acpRegistryAgentSchema` / `AcpRegistryAgent`, `AcpRegistryDistribution`
  (binary | npx | uvx), `AcpRegistryIntegrity` (sha256 | https-only).
- `src/shared/schemas/harness-install.ts` + `src/shared/rpc/harness-install.ts`: `HarnessInstallRpcGroup`
  (`harnessInstall:state` / `:start` / `:remove` {driver}, `:cancel` {driver, operationId}, all → state),
  `HarnessInstallRpcError`, `harnessInstallRpcMessages`, `harnessInstallStateSchema` / `HarnessInstallState`,
  `HarnessInstallPhase`, `idleHarnessInstallState(driver)`.
- `src/shared/schemas/harness-auth.ts` + `src/shared/rpc/harness-auth.ts`: `HarnessAuthRpcGroup`
  (`harnessAuth:state` / `:logout` {instanceId}, `:start` {instanceId, methodId?}, `:respond` {instanceId, flowId,
  interactionId, response}, `:complete` {instanceId, flowId, callbackUrl}, `:cancel` {instanceId, flowId}, all →
  state), `HarnessAuthRpcError`, `harnessAuthRpcMessages`, `harnessAuthStateSchema` / `HarnessAuthState`,
  `HarnessAuthMethod`, `HarnessAuthInteraction` (browser | credentials | deviceCode), `HarnessAuthResponse`,
  `idleHarnessAuthState(instanceId)`.
- All three groups are merged into `ApplicationRpcGroup` and registered in `index.ts`. Placeholder handlers that
  fail with `unavailable` (B1 replaces them): `acpRegistryHandlers()`, `harnessInstallHandlers()`,
  `harnessAuthHandlers()` in `src/platform/electron/main/rpc/{acp-registry,harness-install,harness-auth}-handlers.ts`.
- Lifecycle: `HarnessInstallChanged { state }` and `HarnessAuthChanged { state }`, app role, category `harnesses`,
  not in the snapshot. Publish through the port `HarnessSetupEvents` (`publishInstall`, `publishAuth`) in
  `src/core/ports/harness-setup-events.ts`, provided by `makeMainLive` (`MainRuntimeOptions.onHarnessInstallChange`,
  `onHarnessAuthChange`; `MainServices` includes it).

**Renderer** (`src/renderer/features/settings/`)

- `harness-command.ts`: `runHarnessCommand`, `HarnessCommandResult<A>` (`{ok: true, value} | {ok: false, message}`).
- `harness-instances-atoms.ts`: `selectHarnessInstances`, `harnessInstanceIdsInUse`, `createHarnessInstance`,
  `upsertHarnessInstance`, `removeHarnessInstance`.
- `acp-registry-atoms.ts`: `acpRegistrySearchQuery`, `acpRegistrySearchKey`, `prepareAcpAgent`, `uninstallAcpAgent`.
- `harness-install-atoms.ts`: `harnessInstallStateQuery`, `harnessInstallKey`, `startHarnessInstall`,
  `cancelHarnessInstall`, `removeHarnessInstall`, `harnessInstallChangedAtom`.
- `harness-auth-atoms.ts`: `harnessAuthStateQuery`, `harnessAuthKey`, `startHarnessAuth`, `respondHarnessAuth`,
  `completeHarnessAuth`, `cancelHarnessAuth`, `logoutHarnessAuth`, `harnessAuthChangedAtom`.
- `use-settings-store.ts`: `useHarnessInstancesStore()` → {settings, instances, idsInUse, create, upsert, remove};
  `useAcpRegistryStore(request | null)` → {search, prepare, uninstall}; `useHarnessInstallStore(driver | null)` →
  {state, start, cancel, remove}; `useHarnessAuthStore(instanceId | null)` → {state, start, respond, complete,
  cancel, logout}. `useHarnessMaintenanceStore` now takes `{instanceId}`.
- `rpc-lifecycle.ts` writes `harnessInstallChangedAtom` and `harnessAuthChangedAtom` on their events.

## Follow-ups

Known bugs and gaps found while closing the wave:

- **Reset leaves a stale Environment row (app bug).** After Reset to defaults, the open Environment section keeps a
  row for a removed plain variable. The next save would send it back to main. Reopening the pane is correct. The
  cause is `reconcileEnvironmentDrafts` in `src/renderer/features/settings/harness-state.ts`, which keeps a saved
  row as an unsaved draft. The e2e case is `test.fail` in `e2e/providers-settings.spec.ts`; remove the annotation
  with the fix.
- **Refresh takes about 20 seconds** when no agent is on PATH, because every Harness is re-probed. Consider a
  per-Harness refresh or a progress hint.
- **Intermittent teardown stall in e2e.** After a reload that follows a Refresh, `app.close()` once took over 15
  seconds while Electron exited with code 0. The test now waits for its own re-probe before it closes. Check
  whether in-flight Harness probes are cancelled on quit.
- **No real update-available state in e2e.** The dev build reports the updater as unsupported. The sidebar and About
  "What's new" flows run through the lifecycle fixture (`e2e/fixtures/renderer-lifecycle.jsx`). A test seam in main
  would let the real app cover them.
- **Provider e2e covers Codex only.** Other Harness kinds share the same panes; add cases when a kind-specific
  behaviour appears.

Out of scope from the plan, still open: multiple instances or accounts per Harness kind; per-project overrides (F3);
the ACP registry wizard (F15); managed runtime install (F11); sign-in flows beyond the existing hints (F10); managed
admin policy (F16).
