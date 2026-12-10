# Transactional effect outbox for workspace intents

Status: proposed
Related: ADR 0032 (Effect-first backend, three isolates), ADR 0037 (versioned RPC boundaries), ADR 0039 (Run ownership,
owner epochs, delivery uncertainty), ADR 0043 (side-chat bring-back), ADR 0044 (Delegated Tasks and wakes), ADR 0051
(chat messages). A research step will benchmark the notification options below and may refine this decision before
it is accepted.

## Context

The workspace store (`src/infrastructure/sqlite/workspace`) runs on one SQLite connection in the workspace worker. The
code that acts on its rows, `ExecutionService`, `DelegationCoordinator` and the side-chat and chat-message services,
runs in the main isolate (`src/platform/electron/main/workspace/host.ts`) next to the agent drivers, and reaches the
store through the worker RPC client (`src/platform/electron/workers/workspace/client.ts`). A store call returns only
after its transaction has committed.

Every "something must happen after this commits" today has its own table, state names and recovery path:

| Intent               | Storage                                       | Lifecycle                                                                              | Who acts, when                                                                                                                    |
| -------------------- | --------------------------------------------- | -------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------- |
| Dispatch             | `workspace_dispatch_intent` (one row per Run) | `pending → claimed → accepted → settled`, or `failed`, `uncertain`, `recoveryRequired` | `ExecutionService` claims and launches right after `beginRun`; `worker-recovery.ts` fails or fences rows of a retired owner epoch |
| Steer                | `workspace_steer_intent`                      | `pending → accepted / failed / uncertain`                                              | `deliverNativeControl`: record, send to the driver, settle in a second transaction; recovery marks `pending` rows `uncertain`     |
| Request response     | `workspace_request_response_intent`           | `pending → accepted / failed / uncertain`, `resolved` when the driver reports it       | same as steer                                                                                                                     |
| Follow-up            | `workspace_follow_up_queue` (+ held flag)     | queued, held, promoted to a Run                                                        | the follow-up pump (a key on the keyed run coordinator) woken after enqueue, cancel and Run end                                   |
| Side-chat bring-back | `workspace_side_chat_bring_back`              | `pending → consumed / superseded / cancelled`                                          | consumed by the parent's next `beginRun`; returned to `pending` on launch failure                                                 |
| Delegation wake      | `wake_state` on `workspace_delegation`        | `notDue → pending → queued → delivered / disposed`                                     | `DelegationCoordinator` enqueues the wake as a follow-up; `listDueDelegationWakes` + `recover(ownerEpoch)` after a restart        |

The pattern is the same each time: commit the decision, then perform a side effect (a native send, a launch, an
enqueue), then commit its outcome. It is implemented five ways. Each recovery path has its own sweep, each test
needs its own way to wait for the background work, and committed events reach subscribers through
`publishCommittedEvent` from whichever code path happened to write them.

## Decision

1. **One outbox table.** A new `workspace_effect_outbox` table holds every pending side effect: `id` (derived from the
   command id, so a replayed command finds its row), `kind`, `key` (the Run, Conversation or Delegation the effect is
   serialized on), `state` (`pending | claimed | done | uncertain | failed`), `owner_epoch`, `attempts`, `payload`
   (a `Schema.Union` of tagged effects: `LaunchRun`, `DeliverSteer`, `DeliverResponse`, `PromoteFollowUp`,
   `DeliverBringBack`, `EnqueueDelegationWake`, ...), `created_at`. Aggregate rows keep their own domain state; the
   outbox only says what still has to be done.
2. **Same transaction.** A command writes its aggregate rows, its execution events, its receipt and its outbox rows in
   the one `sql.withTransaction` the store already uses. Either all of them commit or none do.
3. **Notify, then drain; no polling loop.** After a store call that enqueued outbox rows returns, the caller in main
   wakes the outbox worker in-process: `wake(key)` on a `KeyedRunCoordinator`
   (`src/core/application/execution/keyed-run-coordinator.ts`) keyed by the effect's `key`. The coordinator already
   guarantees that a wake during a drain runs one more pass, so a row enqueued mid-drain is never missed and a burst of
   wakes folds into one pass. Each pass claims the key's `pending` rows in order and runs them until none are left.
   The store reports which keys it enqueued in the command result, so the caller does not guess.
4. **How the signal crosses processes.** The writer that commits (the workspace worker) is not the process that
   executes effects (main). The primary signal is the RPC reply itself: it arrives only after commit, in the process
   that will execute the effect. For outbox rows written by the worker on its own (recovery during `acquireOwnerEpoch`,
   a future worker-side command), the worker emits an `outboxEnqueued { keys }` event on its existing event stream
   (`SupervisedRpcWorker` `events`, published after commit) and main wakes the same coordinator. Options kept for the
   research step, only if a cross-connection signal is ever needed (a second connection or process writing the file):
   - `PRAGMA data_version`: changes when another connection commits. Cheap, but only detectable by reading it, so it
     is still a poll; acceptable at most as the long safety sweep below.
   - SQLite update/commit hooks: same connection only, `update_hook` fires before commit (it must be paired with a
     commit hook), and `node:sqlite`, which `@effect/sql-sqlite-node` uses, does not expose them today. Not usable as
     the primary signal; to be confirmed by the research step.
5. **One worker, results as commands.** The outbox worker lives in main and runs each effect with the services it
   needs (driver sessions, the follow-up queue). It never writes domain state directly: the outcome goes back to the
   store as an ordinary idempotent command (`settleSteer`, `acknowledgeDispatch`, `completeOutboxEffect`, ...) that
   updates the aggregate, appends the event and marks the outbox row `done` in one transaction.
6. **Delivery semantics stay ADR 0039's.** A native send is not idempotent. A row is `claimed` (with the owner epoch)
   in its own transaction before the send; a claimed row found after a crash or an epoch change is settled
   `uncertain` and never re-sent. Only effects that are idempotent by construction (enqueue a wake, promote a
   follow-up, both keyed by command id) are retried.
7. **Recovery sweep, not polling.** The worker reads the table in exactly two situations: (a) once at startup and after
   a workspace worker respawn, before the workspace context is published, to drain rows a crash left `pending` and to
   settle stale `claimed` rows as `uncertain`; (b) optionally a safety sweep every few minutes (proposed: 5) that only
   wakes keys with `pending` rows older than the sweep interval. (b) exists to bound the damage of a missed wake caused
   by a bug, it is logged when it finds work, and the research step decides whether it is kept.
8. **Publish after commit.** Subscribers (renderer event projection, `DelegationCoordinator.observe`, chat waits) see
   an event only after the transaction that wrote it committed, through one publish point after the store call
   returns, not from inside the effect code.
9. **Deterministic tests.** The worker exposes `drain(): Effect<void>` (wake every key with pending rows and
   `awaitIdle()`), so execution and delegation tests run a command, `drain()`, and assert, with fake drivers and
   `TestClock`, without sleeps or polling.

## Migration plan

1. Add `workspace_effect_outbox` as a new migration and an `outbox.ts` aggregate module (enqueue, claim, complete,
   list pending keys); no producer yet. Add the `OutboxWorker` with `drain()` behind a port in core.
2. Move delegation wakes: `settleDelegation` enqueues `EnqueueDelegationWake`; the worker enqueues the follow-up.
   `wake_state` stays as the domain view; `listDueDelegationWakes` becomes the startup sweep for old rows.
3. Move side-chat bring-back delivery and follow-up promotion; the follow-up pump becomes outbox keys.
4. Move steer and request-response delivery (`deliverNativeControl`), keeping `workspace_steer_intent` and
   `workspace_request_response_intent` as history read models for the timeline counts.
5. Move dispatch launch and its recovery (`worker-recovery.ts`) last, since it carries the owner-epoch fencing.
6. A final migration copies any still-pending legacy intent rows into the outbox. Old tables are kept read-only (the
   migration registry is append-only) until a later migration drops columns nothing reads.

Each step keeps the `WorkspaceStore` port's existing operations working and the RPC wire contract stable; new
operations are additive.

## Consequences

- One recovery path, one place to look for "what is still owed", one test hook.
- Every committed intent is executed, at most once for native sends, without a periodic loop: latency is one RPC
  reply plus one coordinator wake.
- Two extra writes per effect (claim, complete). The workspace connection already serializes writes, so throughput
  is bounded by the same lock; the research step measures it.
- The payload union becomes a stored format: tags and fields follow the payload rules in
  `src/infrastructure/sqlite/workspace/AGENTS.md` (optional additions, never a silent tightening).
- Until the migration finishes, two mechanisms coexist; each step must move one intent completely.

## Alternatives considered

- **Polling the outbox as the primary mechanism** (a loop every N ms reading `pending` rows). Rejected: latency is
  bounded by the interval, so steering and launches would feel slower or the loop would run constantly; it costs
  reads and wakeups while idle (battery, a busy worker), makes tests depend on time, and hides missed-wake bugs instead
  of exposing them. Polling survives only as the startup recovery sweep and the optional multi-minute safety sweep.
- **Full event sourcing** (derive every aggregate from the execution event log). Rejected: the store already keeps
  mutable aggregates with receipts and an event log for timelines; rebuilding projections, snapshotting and schema
  evolution of every event would be a much larger change than the problem (scattered side-effect bookkeeping) needs.
- **Keep per-intent tables, share only a helper.** Rejected: the helper cannot unify recovery or give one `drain()`;
  the five lifecycles would still drift.
- **Run effects inside the workspace worker.** Rejected: driver sessions, native processes and the orchestration
  endpoint live in main (ADR 0032, ADR 0039); moving them would cross the isolate boundary for every native call.
- **A cross-connection SQLite signal as the primary wake** (`data_version`, hooks). Rejected for now: there is one
  writer connection and the RPC reply already carries the commit signal; see item 4.
