# Transactional effect outbox for workspace intents

Status: accepted
Related: ADR 0032 (Effect-first backend, three isolates), ADR 0037 (versioned RPC boundaries), ADR 0039 (Run ownership,
owner epochs, delivery uncertainty), ADR 0043 (side-chat bring-back), ADR 0044 (Delegated Tasks and wakes), ADR 0051
(chat messages).

## Context

The workspace store (`src/infrastructure/sqlite/workspace`) runs on one SQLite connection (`node:sqlite` through
`@effect/sql-sqlite-node`, WAL) in the workspace worker thread. The code that acts on its rows, `ExecutionService`,
`DelegationCoordinator` and the side-chat and chat-message services, runs in the main isolate
(`src/platform/electron/main/workspace/host.ts`) next to the agent drivers, and reaches the store through the worker
RPC client (`src/platform/electron/workers/workspace/client.ts`). A store call returns only after its transaction has
committed. There is one process and one writer connection.

Every "something must happen after this commits" had its own table, state names and recovery path:

| Intent               | Storage                                       | Lifecycle                                                                              | Who acts, when                                                                                                                    |
| -------------------- | --------------------------------------------- | -------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------- |
| Dispatch             | `workspace_dispatch_intent` (one row per Run) | `pending → claimed → accepted → settled`, or `failed`, `uncertain`, `recoveryRequired` | `ExecutionService` claims and launches right after `beginRun`; `worker-recovery.ts` fails or fences rows of a retired owner epoch |
| Steer                | `workspace_steer_intent`                      | `pending → accepted / failed / uncertain`                                              | `deliverNativeControl`: record, send to the driver, settle in a second transaction; recovery marks `pending` rows `uncertain`     |
| Request response     | `workspace_request_response_intent`           | `pending → accepted / failed / uncertain`, `resolved` when the driver reports it       | same as steer                                                                                                                     |
| Follow-up            | `workspace_follow_up_queue` (+ held flag)     | queued, held, promoted to a Run                                                        | the follow-up pump (a key on the keyed run coordinator) woken after enqueue, cancel and Run end                                   |
| Side-chat bring-back | `workspace_side_chat_bring_back`              | `pending → consumed / superseded / cancelled`                                          | consumed by the parent's next `beginRun`; returned to `pending` on launch failure                                                 |
| Delegation wake      | `wake_state` on `workspace_delegation`        | `notDue → pending → queued → delivered / disposed`                                     | `DelegationCoordinator` set the wake `pending` after settling, then enqueued it; `listDueDelegationWakes` replayed it on recovery |

The delegation wake shows the cost: settling the Delegation and owing its wake were two transactions, so a crash between
them lost the wake, and the replay needed its own paged sweep. Ad hoc triggers filled other gaps (a follow-up pump fired
by the RPC handler after Git initialization). Each path had its own way for tests to wait for background work.

## Decision

1. **One outbox table for owed side effects.** `workspace_effect_outbox` (migration 020):
   `id INTEGER PRIMARY KEY AUTOINCREMENT`, `kind`, `payload` (JSON of the effect), `status`
   (`pending | claimed | done | dead`), `attempts`, `available_at` (epoch ms, `0` = due now), `claimed_by` (owner
   epoch), `last_error` (a fixed code), `created_at`, `dedupe_key`; index `(status, available_at, id)`. The payload
   is a `Schema.Union` of tagged effects in `src/shared/schemas/workspace-outbox.ts`; the tag is the `kind`. Tags and
   fields are a stored format: add, never rename or tighten. `dedupe_key` is unique among **pending** rows only (a
   partial unique index), so one pending request covers any number of identical ones, while a row being executed never
   swallows a request that arrives during its run.
2. **Same transaction.** A command writes its domain rows, events, receipt and outbox rows in the one
   `sql.withTransaction` it already uses. Either all commit or none do.
3. **Notify after commit, in main, from one place.** The RPC reply reaches main only after the worker committed, so it is
   the commit signal, in the process that executes the effects. The main-side store adapter
   (`withOutboxSignal`, `src/platform/electron/main/workspace/outbox-signal.ts`) wakes the dispatcher after every
   successful call to an operation listed in `OUTBOX_WRITES`; callers never signal. A tripwire test fails when a new
   store call site starts enqueuing outbox rows without being listed. Owner acquisition also writes outbox rows; the
   startup sweep below covers it.
4. **One dispatcher per owner epoch, on the keyed run coordinator.** `makeOutboxDispatcher`
   (`src/core/application/execution/outbox-dispatcher.ts`) drains one coordinator key: a wake during a drain runs one
   more pass, a burst of wakes folds into one pass, a wake is never lost. A pass claims due rows (`status = 'pending' AND
available_at <= now`, oldest first, at most 100) for its owner epoch in one statement
   (`UPDATE … SET status = 'claimed', claimed_by = :epoch, attempts = attempts + 1 … RETURNING`), runs each through
   the handler registered for its kind, settles it, and claims again until nothing is due. The claim also returns the
   earliest `available_at` still pending. Only the current owner epoch may claim or settle (the fencing of ADR 0039),
   so no time leases are needed.
5. **No polling: one timer.** After a drain the dispatcher arms a single timer (a `FiberHandle`) at the earliest pending
   `available_at`, or none when nothing is owed. Wake sources: the post-commit signal, that timer, and the startup sweep.
   An idle outbox is never read.
6. **Retries and giving up.** A failed handler is retried at `now + backoff(attempts)` (1 s doubling, capped at five
   minutes); after 8 attempts the row becomes `dead` with a fixed error code and a warning is logged. A row this version
   cannot decode becomes `dead` (`invalid-payload`) instead of blocking the claim.
7. **At least once, so handlers are idempotent.** A crash or a stop can leave a row `claimed`. The next
   `acquireOwnerEpoch` releases every row a retired epoch left claimed back to `pending` (and drops `done` rows) in its
   own transaction, and the new owner runs it again. Handlers therefore act through commands that dedupe by command id
   (receipts): the delegation wake enqueues its follow-up under the existing `delegation-wake:…` command id. Those
   prefixes are part of the storage format.
8. **Startup sweep and shutdown.** The host builds the dispatcher with the execution owner of each epoch, inside its
   scope, and wakes it once after Delegation recovery; the host opens the execution owner at startup whenever an outbox
   row is owed (`readOutboxDueAt`). On retirement the dispatcher is stopped first, within the forced-fiber share of
   `shutdownBudget`, so no handler starts work the execution service is about to refuse; an interrupted row stays
   claimed and is released at the next start. Nothing waits for the outbox to empty before quit.
9. **Deterministic tests.** `drain` wakes the dispatcher and waits until nothing due is left; tests use it with
   `it.effect` and `TestClock`, never sleeps.

### What moved, what stays

- **Moved:** the delegation wake. `settleDelegation` takes the wake decision (`wakeState: pending | disposed`, made
  under the Delegation lock) and enqueues `delegation.wake { delegationId, settledAt }` with the settlement. The handler
  (`DelegationCoordinator.deliverWake`) queues the wake follow-up if the wake is still owed by that settlement. The
  dedupe key names the settlement (`delegation.wake:<delegationId>:<settledAt>`): a resumed Delegation settles again
  and owes a new wake, which an entry of the earlier settlement still pending for a retry must not swallow; that older
  entry later finds its settlement replaced and settles `done` without queueing anything.
  Recovery of a promoted wake Run that never launched enqueues the entry again. Migration 020 copies wakes still
  pending into the outbox, so the coordinator's recovery no longer replays wakes (`listDueDelegationWakes` had no caller left and was
  removed in workspace worker protocol 22). `wake_state` stays the domain view.
- **Moved:** the follow-up pump owed after Git initialization (`releaseGitInitialization`) and after a side-chat
  bring-back returns to `pending` (`failDispatch` and owner recovery), as `followUp.pump`. The RPC handler's ad hoc
  pump after Git initialization is gone. The pump applies the hold rules itself (ADR 0044), so an extra pump is harmless.
- **Stays:** steer and request response keep record, send, settle (ADR 0039): a native send is not idempotent, an
  uncertain delivery is never retried, so they do not fit an at-least-once outbox. `workspace_dispatch_intent` stays the
  Run ownership and fencing register. The follow-up queue stays the per-Conversation queue with its hold rule; the
  outbox carries only the "a pump is needed" signal. The pump after a Run ends stays an in-process wake: it has no
  commit of its own to attach to, it depends on in-memory worker state, and the startup scan already covers a crash.

## Measurements

A benchmark reproduced the topology (store in a worker thread on `node:sqlite` WAL, executor in the main thread writing
through request/reply): 1000 items under load, then 45 s idle.

| Signal                                 | Latency p50 / p99 | Idle wakeups (45 s) | Notes                                                               |
| -------------------------------------- | ----------------- | ------------------- | ------------------------------------------------------------------- |
| Poll every 250 ms                      | 130 ms / 259 ms   | 175                 | latency bounded by the interval                                     |
| Poll every 1 s                         | 520 ms / 1002 ms  | 44                  | crash recovery 546 ms                                               |
| **Notify in main after the RPC reply** | 3.6 ms / 11 ms    | 0                   | chosen; startup sweep recovered 200 crashed rows in 15 ms           |
| Worker event after commit              | 3.3 ms / 10 ms    | 0                   | equivalent, needs an extra event channel                            |
| `PRAGMA data_version` every 50 ms      | 34 ms / 66 ms     | 725 timer ticks     | still a poll                                                        |
| `fs.watch` on the WAL file             | 3.8 ms / 9.6 ms   | 0                   | half of its claims were empty (self-wakeups); unreliable on Windows |
| Trigger calling a JS function          | 3.1 ms / 6.2 ms   | 0                   | fires before commit: it signalled rows that were later rolled back  |

`node:sqlite` exposes no update or commit hooks.

## Consequences

- One place to look for "what is still owed", one recovery path (release at owner acquisition plus the startup sweep),
  one test hook.
- Latency is one RPC reply plus one coordinator wake; an idle app does no outbox work.
- Two extra writes per effect (claim, settle) on the already serialized connection; measured throughput stayed at about
  630 items/s.
- A write that bypasses the adapter does not signal; its rows run at the next wake (another commit, a retry timer, the
  next start). The tripwire test and `OUTBOX_WRITES` keep that list honest.
- After a crash an effect can run twice; handlers must stay idempotent through receipts.

## Alternatives considered

- **Polling the outbox** (a loop every N ms reading `pending` rows). Rejected: latency bounded by the interval (130 ms
  p50 at 250 ms, 520 ms at 1 s), constant reads and wakeups while idle, tests that depend on time, and missed-wake bugs
  hidden instead of exposed.
- **`PRAGMA data_version`, `fs.watch`, SQLite hooks or triggers calling into JS** as the wake. Rejected: still a poll,
  self-wakeups and Windows unreliability, not exposed by `node:sqlite`, or signalled before commit. There is one writer
  connection, and the RPC reply already carries the commit signal.
- **A worker event after commit.** Equivalent in latency, but it adds a second channel for a signal main already has.
  Kept as the option if the worker ever writes outbox rows on its own outside owner acquisition.
- **Time leases on claimed rows.** Not needed: one executor per owner epoch, and acquisition releases a retired epoch's
  claims.
- **Moving steer, request response and dispatch into the outbox.** Rejected: native sends are not idempotent (ADR 0039),
  and dispatch carries Run ownership.
- **Full event sourcing.** Rejected: a much larger change than the problem needs.
- **Run effects inside the workspace worker.** Rejected: driver sessions and native processes live in main (ADR 0032,
  ADR 0039).
