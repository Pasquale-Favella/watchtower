import * as Cause from 'effect/Cause'
import * as Clock from 'effect/Clock'
import * as Effect from 'effect/Effect'
import * as FiberHandle from 'effect/FiberHandle'
import type * as Scope from 'effect/Scope'

import { makeKeyedRunCoordinator } from '@/core/application/execution/keyed-run-coordinator.js'
import type { WorkspaceStore } from '@/core/ports/workspace-store.js'
import {
  OUTBOX_CLAIM_LIMIT,
  type OutboxFailureCode,
  type WorkspaceOutboxEffect,
  type WorkspaceOutboxEntry,
  type WorkspaceOutboxKind,
} from '@/shared/schemas/workspace-outbox.js'

/** The only key of the outbox drain: one claim loop serves every entry. */
const OUTBOX = 'workspace-effect-outbox'

/** Runs one outbox effect. It must be idempotent: after a crash an entry can run again (ADR 0052). */
export type OutboxHandler<K extends WorkspaceOutboxKind> = (
  effect: Extract<WorkspaceOutboxEffect, { readonly _tag: K }>,
  entry: WorkspaceOutboxEntry,
) => Effect.Effect<void, unknown>

export type OutboxHandlers = { readonly [K in WorkspaceOutboxKind]: OutboxHandler<K> }

export interface OutboxDispatcherOptions {
  readonly store: Pick<WorkspaceStore['Service'], 'claimOutboxEffects' | 'settleOutboxEffect'>
  readonly ownerEpoch: number
  readonly handlers: OutboxHandlers
  /** Claims after which a failing entry is given up. */
  readonly maxAttempts?: number | undefined
  /** Delay before the next attempt, given the attempts made so far. */
  readonly backoffMs?: ((attempts: number) => number) | undefined
  /** Called once per entry given up (settled `dead`), after its Operational log record. */
  readonly onDead?: ((entry: DeadOutboxEntry) => Effect.Effect<void>) | undefined
}

/** An outbox entry given up: its kind, the claims it took and the fixed code stored as `last_error`. */
export interface DeadOutboxEntry {
  readonly id: number
  readonly kind: string
  readonly attempts: number
  readonly lastError: OutboxFailureCode
}

/** Files one Operational log record per entry given up, so a dead row is visible without opening the database. */
const logDeadEntry = (entry: DeadOutboxEntry) =>
  Effect.logWarning('workspace.outbox.dead').pipe(
    Effect.annotateLogs({
      event: 'workspace.outbox.dead',
      kind: entry.kind,
      attempts: entry.attempts,
      code: entry.lastError,
    }),
  )

export interface OutboxDispatcher {
  /** Asks for a drain: call it after a store write that enqueued outbox entries has committed. Never waits. */
  readonly wake: Effect.Effect<void>
  /** Wakes and waits until nothing due is left, including entries enqueued by the handlers it ran. */
  readonly drain: Effect.Effect<void>
  /** Stops for good: interrupts a running drain and the retry timer. Claimed entries are released by the next owner. */
  readonly stop: Effect.Effect<void>
}

export const OUTBOX_MAX_ATTEMPTS = 8
const MAX_BACKOFF_MS = 5 * 60_000

/** 1 s, 2 s, 4 s, ... capped at five minutes. */
export const outboxBackoffMs = (attempts: number): number =>
  Math.min(MAX_BACKOFF_MS, 1_000 * 2 ** Math.max(0, attempts - 1))

/**
 * Executes the workspace effect outbox for one owner epoch. Nothing polls: a drain runs when `wake` is called (after a
 * commit, at startup), and one timer is armed at the earliest `availableAt` still pending, for retries. A drain claims
 * due entries, runs each through its handler and settles it; it claims again until nothing is due.
 *
 * Its fibers belong to the current Scope.
 */
export const makeOutboxDispatcher = Effect.fnUntraced(function* (
  options: OutboxDispatcherOptions,
): Effect.fn.Return<OutboxDispatcher, never, Scope.Scope> {
  const { store, ownerEpoch, handlers } = options
  const maxAttempts = options.maxAttempts ?? OUTBOX_MAX_ATTEMPTS
  const backoffMs = options.backoffMs ?? outboxBackoffMs
  const timer = yield* FiberHandle.make<unknown, never>()
  let stopped = false
  let failedPasses = 0

  // Late-bound: the timer wakes the coordinator that is built below.
  const wakeRef: { wake: Effect.Effect<void> } = { wake: Effect.void }

  /** One timer for the whole outbox, re-armed after every drain at the earliest pending entry. */
  const arm = (dueAt: number | null, now: number): Effect.Effect<void> =>
    dueAt === null || stopped
      ? FiberHandle.clear(timer)
      : FiberHandle.run(
          timer,
          Effect.sleep(Math.max(0, dueAt - now)).pipe(Effect.andThen(Effect.suspend(() => wakeRef.wake))),
        ).pipe(Effect.asVoid)

  const settle = (entry: WorkspaceOutboxEntry, outcome: Parameters<typeof store.settleOutboxEffect>[0]['outcome']) =>
    store.settleOutboxEffect({ id: entry.id, ownerEpoch, outcome })

  const reportDead = (entry: DeadOutboxEntry) =>
    logDeadEntry(entry).pipe(Effect.andThen(options.onDead ? options.onDead(entry) : Effect.void))

  const giveUp = (entry: WorkspaceOutboxEntry, error: OutboxFailureCode) =>
    settle(entry, { _tag: 'dead', error }).pipe(
      Effect.andThen(reportDead({ id: entry.id, kind: entry.effect._tag, attempts: entry.attempts, lastError: error })),
    )

  const runEntry = Effect.fnUntraced(function* (entry: WorkspaceOutboxEntry) {
    const handler = handlers[entry.effect._tag] as OutboxHandler<WorkspaceOutboxKind> | undefined
    if (!handler) return yield* giveUp(entry, 'no-handler')
    const exit = yield* Effect.exit(handler(entry.effect, entry))
    if (exit._tag === 'Success') return yield* settle(entry, { _tag: 'done' })
    // An interrupted handler leaves its entry claimed; the next owner releases and runs it again.
    if (Cause.hasInterruptsOnly(exit.cause)) return yield* Effect.failCause(exit.cause)
    if (entry.attempts >= maxAttempts) return yield* giveUp(entry, 'handler-failed')
    const now = yield* Clock.currentTimeMillis
    yield* settle(entry, { _tag: 'retry', availableAt: now + backoffMs(entry.attempts), error: 'handler-failed' })
  })

  const pass = Effect.gen(function* () {
    while (!stopped) {
      const now = yield* Clock.currentTimeMillis
      const claim = yield* store.claimOutboxEffects({ ownerEpoch, now, limit: OUTBOX_CLAIM_LIMIT })
      // Rows this version cannot read were settled `dead` by the claim itself.
      for (const dead of claim.abandoned ?? []) yield* reportDead({ ...dead, lastError: 'invalid-payload' })
      for (const entry of claim.entries) yield* runEntry(entry)
      if (claim.entries.length === 0) {
        failedPasses = 0
        return yield* arm(claim.nextDueAt, now)
      }
    }
  })

  const coordinator = yield* makeKeyedRunCoordinator<string, unknown, never>({
    drain: () =>
      pass.pipe(
        Effect.catchCause(cause => {
          if (Cause.hasInterruptsOnly(cause)) return Effect.failCause(cause)
          // A failed claim or settlement leaves nothing armed, so the drain is retried on the same backoff.
          failedPasses += 1
          return Effect.logWarning('Outbox drain failed', cause).pipe(
            Effect.andThen(Clock.currentTimeMillis),
            Effect.flatMap(now => arm(now + backoffMs(failedPasses), now)),
          )
        }),
      ),
  })

  const wake = Effect.suspend(() => (stopped ? Effect.void : coordinator.wake(OUTBOX)))
  wakeRef.wake = wake

  return {
    wake,
    drain: Effect.suspend(() => (stopped ? Effect.void : coordinator.run(OUTBOX))),
    stop: Effect.suspend(() => {
      stopped = true
      return FiberHandle.clear(timer).pipe(Effect.andThen(coordinator.interrupt(OUTBOX)))
    }),
  } satisfies OutboxDispatcher
})
