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
- Ports (the interface only) live in `src/core/ports`; implementations live in
  `src/infrastructure` or `src/platform` and depend on core, never the reverse.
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
  `src/platform/electron/main/rpc/` (or the worker protocol boundary), with a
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
- Recurring and retrying work uses `Schedule`/`Effect.sleep` on the Clock, so
  TestClock controls it. Never `setTimeout` or `Date.now()` in Effect code.
- Files that hold state (settings, caches, manifests) are written through the
  shared atomic write helper (temp file in the same directory, then rename), not
  with an in-place `writeFile`.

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
  `Effect.run*` calls, polling loops and real-time timers. They only go down:
  after migrating a file run `node scripts/lint/test-ratchets.mjs --write` (it
  refuses to raise a budget).

## Before you push

- Is the capability reachable from every entry point that needs it: the RPC
  handler, the ledger MCP tools, scheduled tasks and the db-worker, not only the
  renderer path you tested?
- Does each new failure have a tagged error with a fixed message, translated
  only at the RPC boundary?
- Is every forked fiber owned by a scope, and does cancelling the caller
  interrupt it?
- Does any new state file go through the atomic write helper?
- Are new `run*` calls only at a composition root, and new tests on
  `it.effect` with no sleeps or polling?
- `npm run typecheck`, `npm run lint`, `npm run lint:effect` and the touched
  tests pass.
