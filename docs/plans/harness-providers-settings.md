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
