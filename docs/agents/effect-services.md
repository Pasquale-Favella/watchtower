# Effect service conventions

How backend capabilities are written in this repository. Read
`node_modules/effect/AGENTS.md` first (see [effect.md](effect.md)); this page
records the choices this codebase made on top of it. ADR 0032 (Effect-first
backend), ADR 0034 (Schema contracts), ADR 0037 (RPC boundaries) and ADR 0038
(engine core and desktop adapters) are the decisions behind it.

## Service modules

- A capability is a `Context.Service` class whose second type argument is the
  interface, with `readonly` members returning `Effect`/`Stream`:
  `export class WorkspaceCheckouts extends Context.Service<WorkspaceCheckouts, { ... }>()('watchtower/...')`.
  The key is `watchtower/<area>/<Name>`.
- Ports (the interface only) live in `packages/core/src/ports`; implementations live in
  `packages/infrastructure/src` or `apps/desktop/src/platform` and depend on core, never the reverse.
- The implementation is an exported layer next to the service. Application
  services use `XxxLive` (`WorkspaceCheckoutsLive`, `ScanSourcesLive`,
  `NodePlatformLive`); a layer that takes options is a function returning the
  layer (`WorkspaceCheckoutsLive(worktreesDirectory)`). Older adapters still use
  `xxxLayer`; keep a file's existing name, use `XxxLive` for new ones.
- Build the service with `Service.of({ ... })` inside `Layer.effect`, and name
  each operation `Effect.fn('Service.operation')`. Use `Effect.fnUntraced` for
  hot or internal helpers that are not a useful span.
- Pure parsing, mapping and formatting stay ordinary functions. Do not wrap a
  helper in a service only to make it injectable.

## Errors

- Expected failures are `Schema.TaggedError` classes with bounded attributes:
  codes as literals, ids, counts, paths you own. No free-form upstream text.
- An underlying exception goes in `cause: Schema.Defect()`. The `message` is
  derived from the attributes (a fixed string per code), never from
  `cause.message`: causes can carry tokens, paths and subprocess output.
- Domain errors stay domain errors through core and infrastructure. They are
  translated to the transport error of an RPC group only in the handler under
  `apps/server/src/rpc/` (or the shell's `apps/desktop/src/platform/electron/main/rpc/`, or the worker protocol boundary), with a
  fixed message per code.
- `Effect.sync` callbacks never throw (lint: `no-bare-throw-in-sync`). Use
  `Effect.try`/`Effect.tryPromise` with a `catch` that builds the tagged error.

## Running and lifetimes

- `Effect.run*` and runtime creation happen only at the composition roots listed
  in `eslint.config.mjs` (`EFFECT_COMPOSITION_ROOTS`, ADR 0032). Everything else
  returns an Effect to its owner.
- An Effect that runs later (a callback, a queued job, a subscription) captures
  its context when it is built: `const context = yield* Effect.context<R>()`
  then `Effect.provide(job, context)`. Exclude `Scope.Scope` from that `R`; a
  deferred job opens its own scope instead of borrowing the caller's.
- Background work is a fiber owned by a scope (`Effect.forkScoped`,
  `Effect.forkIn(scope)`). Cancellation is fiber interruption; new code does not
  thread an `AbortSignal` through Effects. Adapt a signal only where a
  Promise/Node API needs one, at the edge.
- A server layer never waits for a host capability (`HostCapabilities.client`, or a
  port built on it such as `SecretCipher`) while it is being built. The shell attaches
  only after the server listens, so the wait can end only by timing out. Ask when an
  operation runs, or from a forked fiber.
- Recurring and retrying work uses `Schedule`/`Effect.sleep` on the Clock, so
  TestClock controls it. Never `setTimeout` or `Date.now()` in Effect code.
- Files that hold state (settings, caches, manifests) are written with
  `writeFileAtomic` (`packages/infrastructure/src/filesystem/atomic-write.ts`): temp file
  in the same directory, mode preserved, synced, renamed, with a retry for a
  briefly locked file on Windows and cleanup on failure or interruption. Core code
  cannot import it and uses the `FileWriter` port (`packages/core/src/ports/file-writer.ts`,
  `FileWriterLive` in the main runtime) instead. Never an in-place `writeFile`,
  never `writeFileSync` on the Electron main thread.
- Cancellation is interruption. A scan or job runs in a fiber the owner can
  interrupt (`FiberHandle` for "one at a time", `FiberSet` for "many, all
  stopped together", `FiberMap` for "one per key"); `AbortSignal` appears only
  inside `Effect.tryPromise({ try: signal => ... })` for native I/O. Do not add
  `signal` parameters to ports or provider contracts.
- Native file I/O drains on interruption (an uninterruptible leaf, so a write or
  a handle is never left half done); outbound HTTP does not. `HttpFetch` is
  GET-only and idempotent, and an interrupted scan discards what it fetched, so
  HttpClient aborts the in-flight request instead of letting it run to its 8 s
  ceiling (up to three attempts with the retry): `scan:abort` waits for the
  scan's finalizers, and a draining request would hold a stop or the next scan
  that long for a result nobody reads. An abort is never retried
  (`isTransientFetchError`). A request with a server-side effect would need
  the opposite choice; make that request uninterruptible at its call site rather
  than changing `HttpFetch`.
- Do not keep fibers in a `Set<Fiber>` or forked with `forkDetach`: use the
  Fiber collections above, created in the owning Scope, so closing it interrupts
  them.

## Shared building blocks

Use these before writing a new variant; each replaced several copies.

- **`rpcBoundary`** (`packages/infrastructure/src/rpc/rpc-boundary.ts`): the one
  error boundary for main-process RPC handlers. `expected` maps a domain error to
  its wire error (exhaustive, by tag/code, never by message text); defects and
  unmapped failures are logged with their cause and cross as the safe generic
  error; interruption propagates unless `interrupted` maps it. Wrap a handler
  with `boundary.effect` / `boundary.stream`.
- **`ErrorReporter`** (`packages/infrastructure/src/rpc/error-reporter.ts`): defects that escape a
  handler's boundary are reported to the Operational log as a code only. Mark an
  expected error with `ErrorReporter.ignore` instead of swallowing it.
- **`IdGenerator`** (`packages/core/src/ports/id-generator.ts`): `randomUuid`,
  `randomHex`, `derivedKey(seed)`. Core never imports `node:crypto`. Derived keys
  are persisted in command ids: the derivation and the seed formats never change.
- **`AppConfig`** (`packages/infrastructure/src/config/app-config.ts`): the isolate's
  startup configuration read once through `Config` (`paths`, `Redacted`
  `secrets`, `features`). Read the section you need from the service; never read
  `process.env` in new code. Tests use `AppConfig.layerWithValues`.
- **`makeProviderSqlite(provider)`**
  (`packages/infrastructure/src/provider-adapters/provider-sqlite.ts`): open/acquire,
  `query`, `rows(schema)` (drops rows that do not decode), `hasTables`,
  `withDatabase`, all failing with one `ProviderDatabaseError{provider,
operation, cause}`. Provider adapters do not define their own database errors.
- **`SupervisedRpcWorker.make`** (`packages/infrastructure/src/runtime/supervised-rpc-worker.ts`):
  one supervised client of a worker thread or a child process (the shell's
  `ServerSupervisor` runs the server on it): generation in a ref, bounded calls (`capacity`,
  `overflow`), respawn on a `Schedule`, an `events` Stream, a `status`
  `SubscriptionRef`, and a drain finalizer. New worker or process clients use it
  instead of a hand-written Promise class.
- **`LifecycleEvents`** (`apps/server/src/lifecycle-events.ts`): the
  main isolate's lifecycle topic (an unbounded `PubSub` with early replay).
  Stores and adapters `publish` into it as a dependency; do not add
  `on*Change` callbacks or `runSync` bridges. `publishUnsafe` is only for
  sources outside Effect.
- **`RendererRpcFibers`** (`packages/infrastructure/src/rpc/rpc-fibers.ts`): a `FiberSet` owning
  each window's RPC server fiber; a disconnect interrupts its own, quit
  interrupts all.
- **Keyed run coordinator**
  (`packages/core/src/application/execution/keyed-run-coordinator.ts`): per-key
  background drains where a wake during a drain re-runs instead of being lost
  (`wake/run/interrupt/awaitIdle`). Use it for "process this key's work until
  idle" instead of flags and ad hoc fibers; see
  `packages/core/src/application/execution/AGENTS.md`.
- **One phase value, not flags**: a lifecycle with several states is a
  `Data.TaggedEnum` in one `Ref`/`SubscriptionRef` (`ExecutionPhase`), moving
  forward only.
- **Context capture at a composition seam**: `Context.omit(Scope.Scope)(yield*
Effect.context())` then `Effect.runPromiseWith(context)` (main runtime, ACP
  driver callbacks). A layer never calls the runtime that is building it.

- **Typed SQL access** (ADR 0053): every query of an owned SQLite store
  (`packages/infrastructure/src/sqlite/**`) is an `effect/sql/SqlSchema` function with
  camelCase SQL aliases, built once per store construction over its `sql`.
  `packages/infrastructure/src/sqlite/sql-schema-support.ts` has `mapSchemaError`,
  `mapNoSuchElement` and `decodeInputWith`; the workspace store wraps them as
  `orInvalidData`, `storedData`, `orNotFound` and `decodeInput`. No inline
  `Schema.decodeUnknown*` in SQL modules (lint; only the helper homes are exempt).
  Reference: `packages/infrastructure/src/sqlite/workspace/coach-chats.ts`; conventions
  in `packages/infrastructure/src/sqlite/workspace/AGENTS.md`.

Folder-level invariants live next to the code:
`packages/infrastructure/src/agent-harnesses/drivers/AGENTS.md`,
`packages/core/src/application/execution/AGENTS.md`,
`packages/infrastructure/src/sqlite/workspace/AGENTS.md`, `apps/desktop/src/renderer/AGENTS.md`.

## Renderer data layer

The renderer side of the same rules (ADR 0036; details in
`.claude/skills/react/effect-atoms.md`):

- A remote read reaches components as `Remote<V>` (`Loading | Ready | Failed`),
  rendered with `<RemoteBoundary>` or `<RemoteNotice>`.
- Invalidation is by reactivity key (`Reactivity.invalidate`,
  `Reactivity.mutation`) in the window runtime, never a React revision counter.
- Commands are `runtime.fn` atoms; pending comes from `waiting`.
- localStorage preferences are `persistedAtom(key, schema, initial)`.

## Tests

- Write Effect tests with `it.effect` from `tests/support/effect.ts` (it
  re-exports `@effect/vitest`). `it.effect` provides TestClock and a Scope;
  `it.live` uses the real clock; `layer(Layer)('block', it => ...)` shares one
  layer across a block. Importing the module refuses outbound network
  connections for the file and fails the test even if the code swallowed the
  error.
- Fake a dependency with `Layer.mock(Service)({ onlyWhatTheTestUses })`: an
  omitted Effect member dies as unimplemented when called.
- No polling and no real-time waits. Signal from the fake with a `Deferred` or
  `Queue` (`Deferred.doneUnsafe` inside a callback-style fake), advance time with
  `TestClock.adjust`, and wait for a background loop to park with
  `observeSleeps(sleeps => ... sleeps.awaitSleep(interval))`.
- The ratchets in `scripts/lint/test-ratchets.json` cap, per test file, manual
  `Effect.run*` calls (`no-manual-effect-runtime-in-tests`), polling loops
  (`no-polling-loop-in-tests`) and real-time timers
  (`no-real-time-wait-in-tests`). A file not listed has a budget of zero, so new
  tests start clean. Budgets only go down: after migrating a file run
  `node scripts/lint/test-ratchets.mjs --write` (it refuses to raise a budget);
  never edit the JSON by hand.

## Before you push

- Is the capability reachable from every entry point that needs it: the RPC
  handler, the ledger MCP tools, scheduled tasks and the db-worker, not only the
  renderer path you tested?
- Does each new failure have a tagged error with a fixed message, translated
  only at the RPC boundary?
- Is every forked fiber owned by a scope, and does cancelling the caller
  interrupt it?
- Does any new state file go through `writeFileAtomic`?
- Does a new RPC handler go through `rpcBoundary`, and a new worker client
  through `SupervisedRpcWorker`?
- Is cancellation fiber interruption, with no new `AbortSignal` parameter?
- Are new `run*` calls only at a composition root, and new tests on
  `it.effect` with no sleeps or polling?
- `pnpm typecheck`, `pnpm lint`, `pnpm lint:effect` and the touched
  tests pass.
