# Developing Watchtower

## Prerequisites

Node.js **22+** (the ledger uses the built-in `node:sqlite` module) and pnpm. The
root `package.json` pins the pnpm version in `packageManager`; any pnpm 12 picks it
up and switches to it. Do not enable Corepack for it.

## Getting started

Install dependencies and launch the app in development:

```bash
pnpm install
pnpm dev        # launches the Electron app with hot reload
```

The README's [Quick start](../README.md#quick-start) covers first-launch
behavior and the macOS Full Disk Access requirement.

## Effect conventions

Watchtower uses Effect 4 for application workflows, service composition,
typed operational failures, and scoped resources. `effect`,
`@effect/platform-node`, `@effect/sql-sqlite-node`, and `@effect/atom-react`
are pinned to `4.0.5`.
Before writing Effect code, read the installed `node_modules/effect/AGENTS.md`
completely and follow its required links, as specified in [the agent
guide](./agents/effect.md). Use the installed source for APIs on this release.

- Compose capabilities with `Context.Service` and `Layer`. Main, db-worker,
  and MCP query processes own separate runtimes and resource lifetimes.
  Keep runtime construction and `run*` calls at composition roots and external
  adapters.
- Put query and command orchestration in `src/main/application/`. Reuse the
  repository capabilities over the isolate's SQL client. Each SQLite operation
  completes synchronously, with no Promise yield inside its transaction.
- Define contracts with Effect Schema and derive their TypeScript types.
  Distinguish stored/encoded representations from decoded values and IPC
  payloads. Preserve unknown-key stripping and extraction skip-and-tally
  behavior. Watchtower has no owned Zod contracts or direct Zod dependency;
  SDK-internal protocol schemas remain the dependency's responsibility.
- Keep calculations and transformations as plain functions. React reads
  shared state through Effect Atom. Each renderer window owns one registry
  and one `Atom.context()` factory; workflow atoms and query atoms share its
  Layer memo map. Keep browser and Electron adaptation at the window root or
  service boundary. Components retain local interaction state.
- Use bounded feature query slots with complete request identity. Same-request
  refresh may retain previous data; changing Scope must hide prior data.
  Activated analytical queries remain mounted until their window closes.
  Unopened Sections stay lazy. Authoritative events invalidate each window's
  own Reactivity service; currency changes only repaint formatted values.
- Application domains use `ApplicationClient` with native AtomRpc queries and
  Effect workflows. Use mutation atoms when one in-flight operation per tag is
  enforced. Concurrent independent commands, including harness probes, call the
  generated client directly so they cannot share another invocation's result.
  Reuse the root factory and protocol
  Layer; rebuilding a client runtime on reconnect can replay mutation inputs.
  Application fetches and subscriptions belong to scoped Effects,
  not component-owned Promise chains. Admitted commands require a window
  owner when they must survive Section navigation. `keepAlive` alone does not
  mount an asynchronous Atom.
- `get.setResult` dispatches when called. Wrap it in `Effect.suspend` when a
  preceding readiness effect must complete before the command is dispatched.
- Lifecycle subscriptions project only their selected categories. Config/reset
  snapshots carry authoritative versions without reading unrelated metadata.
  Invalidating a committed write must never depend on scan-status or harness
  hydration. Reset events clear old ledger query members before refetching.
- Test services with substitute Layers and fakes. Use `TestClock` for
  time-dependent behavior and real SQLite integration tests for transaction
  and migration behavior. Check expected failure, interruption, and cleanup
  where the workflow owns resources.

See [the architecture](./architecture.md#the-effect-first-backend),
[ADR 0032](./adr/0032-effect-first-backend-architecture.md), and
[ADR 0034](./adr/0034-effect-schema-contract-authority.md),
[ADR 0036](./adr/0036-effect-renderer-composition.md), and
[ADR 0037](./adr/0037-versioned-effect-rpc-boundaries.md) for the current
boundaries. Earlier ADR adoption limits are historical where these decisions
supersede them.

## Scripts

Run them from the repository root; the app's own scripts are reachable with
`pnpm --filter watchtower-desktop <script>`, and any package's with
`pnpm --filter <name> <script>`.

| Command                                              | What it does                                                                                                |
| ---------------------------------------------------- | ----------------------------------------------------------------------------------------------------------- |
| `pnpm dev`                                           | Run the app in development (electron-vite)                                                                  |
| `pnpm build`                                         | Compile main, preload, renderer and server bundles into `apps/desktop/out`                                  |
| `pnpm server`                                        | Run a built server alone: `pnpm server -- --data-dir <dir>` (after `pnpm --filter watchtower-server build`) |
| `pnpm cli`                                           | Build the server and the `watchtower` command, then run it: `pnpm cli serve`, `pnpm cli run "…"`            |
| `pnpm preview`                                       | Preview a built app                                                                                         |
| `pnpm typecheck`                                     | Type-check every TypeScript project of the workspace with TypeScript 7 (`scripts/typecheck.mjs`)            |
| `pnpm lint:effect`                                   | Run Effect diagnostics for every package and app project, then check positive/negative fixtures             |
| `pnpm test`                                          | Run Vitest over every workspace project (`packages/*`, `apps/*` and the root tooling tests)                 |
| `pnpm test:e2e`                                      | Build the bundles, then run the Playwright Electron smoke (`apps/desktop/e2e`)                              |
| `pnpm lint`                                          | ESLint v9 flat gate (`eslint.config.mjs`) — blocking in CI (`test.yml`)                                     |
| `pnpm lint:fix`                                      | Autofix what ESLint can (import order), report the rest                                                     |
| `pnpm format`                                        | Rewrite everything with Prettier (`.prettierrc.json`)                                                       |
| `pnpm format:check`                                  | Check formatting with Prettier; blocking in CI                                                              |
| `pnpm package`                                       | Build + package for the platform you are on (NSIS on Windows, DMG/zip on macOS, AppImage/deb on Linux)      |
| `pnpm package:win` / `package:mac` / `package:linux` | Build + package a specific platform (macOS must be built on macOS)                                          |
| `pnpm icons`                                         | Regenerate `apps/desktop/build/icon.png` from `assets/watchtower-logo.svg`                                  |
| `pnpm pricing:bundle`                                | Regenerate the bundled LiteLLM pricing snapshot of `@watchtower/infrastructure`                             |

Vitest runs one project per workspace package; `pnpm test --project core` (or
`infrastructure`, `shared`, `test-support`, `desktop`, `cli`, `tooling`) narrows a run to one.
Each project runs from its package directory, so paths in a test are relative to
its package.

### TypeScript

TypeScript 7, the native compiler, is the one type checker: `pnpm typecheck`,
`lint:effect` (`@effect/tsgo` embeds the same 7.0.2 compiler) and the editor all
use it. It is installed as `@typescript/native`, an alias of `typescript@7`.
The classic `typescript` 5.9 package is still installed, only as a parsing
library: typescript-eslint requires it and the AST-scanning tests and scripts call
`ts.createSourceFile`. Nothing type-checks with it. Because both packages ship a
`tsc` executable, a bare `tsc` can pick either one; use `pnpm typecheck`, or
`pnpm --filter <package> typecheck` for one package.

The `@effect/language-service` entry in the tsconfig plugin list is the plugin
identifier consumed by `@effect/tsgo`; the Effect diagnostics do not come from a
separately installed npm package. The checked-in VS Code settings turn on the
native TypeScript 7 language server from `node_modules/@typescript/native`
(`js/ts.experimental.useTsgo`); install the TypeScript 7 extension. For Effect
editor diagnostics in other editors, see `pnpm exec effect-tsgo setup --help`.

## End-to-end tests

Unit/integration coverage lives in each package's `tests/` (Vitest). The Electron
smoke lives in `apps/desktop/e2e/` (Playwright, `apps/desktop/playwright.config.ts`)
and drives the real app window:

```bash
pnpm test:e2e
```

What it does: builds the current bundles (`apps/desktop/out/`, git-ignored), launches
`electron .` with a fresh `--user-data-dir` under the OS temp root, and
asserts boot (window title), first-run onboarding dismissal, and
Overview ↔ Sessions navigation with no renderer `pageerror`. The temp profile
is deleted afterwards. The development and packaged suites share a controlled
Codex provider history and isolated provider directories under that profile.
They exercise real discovery, parsing, SQLite and queries without reading the
host's assistant history.

First launch scans the fixture before dismissing onboarding. The startup
ceiling also accommodates slower CI hosts; tests fail on the visible scan
error state instead of treating it as readiness.

Notes:

- No browser download needed: Electron specs drive the repo's own Electron
  binary, so `npx playwright install` is NOT required.
- `pnpm --filter watchtower-desktop exec playwright test` alone reuses the last
  `pnpm build` output when you want to iterate without rebuilding.
- Linux without a display needs a virtual server (`xvfb-run -a pnpm
test:e2e`); Windows and macOS run headed as-is. There is no headless mode:
  Electron always opens a real window (Linux fakes the display via xvfb).
- PR CI runs the suite through `.github/workflows/e2e.yml` on Windows and Linux
  (`xvfb-run`), split into shards of similar duration. CI retries a failed test
  up to twice and reports it as flaky; a test that fails every attempt fails
  the job. `test.only` fails CI.
- `test.yml` selects application checks from changed paths and calls `e2e.yml`
  inside the same run. See [release and CI selection](releases.md#ci-selection).

### Adding a spec

`apps/desktop/e2e/app.ts` owns the launch fixture — reuse it, don't relaunch by hand:

| File                          | Covers                                                                                                                                                |
| ----------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------- |
| `e2e/app.ts`                  | `launchApp` (isolated `--user-data-dir`, `pageErrors` tap), `dismissOnboarding`, `waitForAnyVisible`, `withApp` (lifecycle + zero-`pageerror` assert) |
| `e2e/smoke.spec.ts`           | Boot, onboarding dismissal, Overview ↔ Sessions                                                                                                       |
| `e2e/sections.spec.ts`        | Every sidebar destination renders (extend the `MARKERS` map for new sections)                                                                         |
| `e2e/command-palette.spec.ts` | Mod+K → filter → Enter navigates                                                                                                                      |

Rules (the boot scan reads the host's real sources read-only, so content
varies machine to machine): never assert data values, row counts, or URLs
(memory-history router); key readiness off `dismissOnboarding` (a hidden
splash also matches pre-mount); assert views with content-OR-empty markers
via `waitForAnyVisible`; wrap every spec in `withApp` (asserts zero
`pageerror`s for you).

## Lint & formatting

ESLint v9 (flat `eslint.config.mjs`) + Prettier (`.prettierrc.json`), scaffolded
in #136 out of #123 (W6/W11/W14 + Phase 1 lint gate):

- **Process boundaries are the point.** The renderer is sandboxed (ADR 0005) and
  the data plane lives on the db-worker (ADR 0023) — `pnpm lint` fails on any
  `electron`/`node:*` import inside `apps/desktop/src/renderer/`, any `main ↔ renderer`
  cross-import, or any `window`/`document` use inside `src/main/`. Preload keeps
  its `import type` contract from `../main/**` (IPC wire types); value imports
  from main would break the sandbox and there are none.
- **Warn-first, by design.** The tree predates the gate, so pervasive
  pre-existing style (non-null assertions, import order, unused vars, control-
  char sanitizer regexes, dynamic cache deletes) reports as warnings while the
  gate stays green — each gets promoted to error with its own cleanup diff in
  the follow-up, never as one giant reformatting PR.
- **Formatting blocks CI.** `pnpm format:check` runs in `test.yml` alongside
  lint. `.prettierignore` preserves hand-authored layouts such as the README
  and excludes generated outputs and vendored skills. `endOfLine` is `auto`;
  preserve each file's existing line endings.
- Editor: install the ESLint + Prettier extensions — `.vscode/settings.json`
  already turns on format-on-save and fix-on-save.

## Project layout

The repository is a pnpm workspace ([ADR 0058](./adr/0058-pnpm-workspaces-monorepo.md)).
Packages depend on each other only through `workspace:*` dependencies, and take
every external version from the catalog in `pnpm-workspace.yaml`:

```
apps/
└─ desktop/                 # watchtower-desktop: the Electron app, the unit that gets packaged
   ├─ src/platform/         # Electron main, preload, workers, MCP; composition roots
   ├─ src/renderer/         # React 19 + Tailwind + shadcn/ui (sandboxed)
   ├─ e2e/                  # Playwright Electron specs
   ├─ build/ scripts/       # packaging resources, packaging and probe scripts
   └─ tests/                # Vitest suites that need the app (platform or renderer)
packages/
├─ shared/                  # @watchtower/shared: Effect Schema contracts and RPC groups
├─ core/                    # @watchtower/core: domain, analytics, application queries, ports
├─ infrastructure/          # @watchtower/infrastructure: providers, SQLite, harnesses, runtimes
└─ test-support/            # @watchtower/test-support: shared Vitest helpers, fixtures, network guard
assets/                     # brand sources
scripts/                    # workspace tooling: CI change selection, lint rules, typecheck
tests/                      # tests of that tooling
```

Each package exports its sources directly (`"./*": "./src/*.ts"`); there is no
package build step. The desktop app bundles the engine packages with
electron-vite, which is why they are dev dependencies of the app while every
runtime library stays in its `dependencies`. Test fixtures another package may
reuse are exported under `@watchtower/<package>/testing/*`.

Architecture decisions are recorded as ADRs in [`docs/adr`](./adr) and
referenced inline in the code, for example the shortcut registry (ADR 0001) in
`apps/desktop/src/renderer/platform/shortcuts.ts`. A glossary of domain terms lives in
[`CONTEXT.md`](../CONTEXT.md).

## Environment variables

| Variable                        | Description                                                                                         |
| ------------------------------- | --------------------------------------------------------------------------------------------------- |
| `WATCHTOWER_CACHE_DIR`          | Override the session-cache directory (set automatically to `<userData>/cache` at startup)           |
| `CSC_LINK` / `CSC_KEY_PASSWORD` | (Optional) code-signing certificate for Windows/macOS builds; signs when present, skips when absent |
