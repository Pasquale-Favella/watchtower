# Execution application layer: invariants

This folder holds the pieces `ExecutionService` (`../commands/execution-service.ts`), `DelegationCoordinator` and the
chat-message service are built from. Read ADR 0039 (Run ownership, delivery uncertainty), ADR 0042 (handoffs),
ADR 0043 (side-chat bring-back) and ADR 0044 (Delegated Tasks and wakes) before changing behaviour here. Core code:
no imports from `infrastructure` or `platform` (lint enforces it).

## Keyed run coordinator (`keyed-run-coordinator.ts`)

- One drain fiber per key. `wake(key)` starts a drain or, if one is running, sets `pending` so it runs exactly one more
  pass after the current one; many wakes during a pass fold into that one pass. A wake is never lost and never starts
  a second fiber for the same key. Keep the no-yield window between the `pending` check and the retirement.
- A failing pass ends that pass only; a pending wake is still served. `settled` sees the last pass's exit.
- `run` = wake and wait for idle; `interrupt` drops the pending wake; `awaitIdle()` waits for every key.
- Drain fibers belong to the Scope that made the coordinator (the execution service's worker scope). After that
  scope closes a wake is a no-op. Never fork drains with `forkDetach`.
- The follow-up pump is one key (`FOLLOW_UP_PUMP`) on this coordinator; it only wakes while `canPumpFollowUps`.
- Tests drive it with `it.effect`, `TestClock` and `Deferred`s (`tests/keyed-run-coordinator.test.ts`), never sleeps.

## Execution phase (`execution-phase.ts`)

- The service's life is one `ExecutionLifecycle` ref: `Accepting` → `Stopping{admissionExpired, workerScopeClosed}`
  → `Stopped{result}`. It only moves forward. Do not reintroduce separate booleans; add a field to the phase instead.
- `Stopped.result` is returned by every later `stopAll`; shutdown runs once.
- `nativeCleanupUnconfirmed` is sticky: once a native resource could not be confirmed closed, queued follow-ups stay
  held for the rest of the process, because a native process may still own their Conversation.

## Shutdown budget (`shutdown-budget.ts`)

- `shutdownBudget(closeDeadlineMs)`: two thirds to let admitted operations and workers drain, the last third to forced
  cleanup, split between fencing Runs / interrupting fibers and closing owned scopes. Every share is at least 1 ms.
- Shutdown writes are bounded by `SHUTDOWN_CONCURRENCY` and isolated per Run, so one refusal does not stop the others.
  A store refusal for a dispatch that already settled is not a stop failure (`isSettledDispatchRefusal`).
- Anything new that must finish before quit has to fit inside these shares; do not add unbounded waits to `stopAll`.

## Idempotency keys

- Commands are idempotent by `commandId` (the store replays the receipt). Ids derived from caller input go through
  `IdGenerator.derivedKey(seed)`: the first 96 bits of SHA-256 as 24 hex chars. These keys are persisted inside
  command ids (`dlg-<key>`, `delegation:<key>`, `chat-steer:<key>`, `chat-message:<key>`, ...), so the derivation
  and the seed formats (`<runId>:<clientRequestId>`, `<runId>:send:<id>`, `<runId>:chat:<id>`) must never change:
  a retry after an upgrade would no longer find its first attempt.
- Deterministic ids built from another command id (`promote:<commandId>`, `queued-run:<commandId>`) are persisted
  too. Treat every such prefix as part of the storage format.
- Use `IdGenerator`, never `node:crypto` or `Math.random`, so tests can fix ids.

## Delivery and ownership

- Native controls (steer, request response) are recorded, sent, then settled; a send whose outcome is unknown settles
  as `uncertain` and is never retried automatically. Writes carry the current `ownerEpoch`; a stale epoch is refused.
- Per-key mutual exclusion uses `makeKeyedMutex` (it drops idle keys); background control fibers live in the
  service's `FiberSet`/worker scope so `stopAll` can interrupt them.
- Wakes, bring-backs and follow-ups share the follow-up queue's hold rule; see ADR 0044 before adding a new origin.
