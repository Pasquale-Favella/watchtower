import {
  makeOutboxDispatcher,
  type OutboxDispatcherOptions,
  type OutboxHandlers,
} from '@watchtower/core/application/execution/outbox-dispatcher'
import type { WorkspaceStore } from '@watchtower/core/ports/workspace-store'
import { sanitizeOperationalRecord } from '@watchtower/shared/logging'
import type { WorkspaceOutboxEffect } from '@watchtower/shared/schemas/workspace-outbox'
import { WorkspaceStoreError } from '@watchtower/shared/schemas/workspace-store'
import { describe, expect, it } from '@watchtower/test-support/effect'
import * as Deferred from 'effect/Deferred'
import * as Effect from 'effect/Effect'
import * as Queue from 'effect/Queue'
import * as TestClock from 'effect/testing/TestClock'

import { operationalLogLoggerLayerWithSink } from '../src/logging/operational-log.js'

interface Row {
  readonly id: number
  readonly effect: WorkspaceOutboxEffect
  status: 'pending' | 'claimed' | 'done' | 'dead'
  attempts: number
  availableAt: number
  lastError: string | null
}

/** An in-memory outbox with the store's claim and settlement rules, recording every claim. */
const fakeOutbox = () => {
  const rows: Array<Row> = []
  const claims: Array<number> = []
  let failNextClaim = false
  const enqueue = (effect: WorkspaceOutboxEffect) =>
    rows.push({ id: rows.length + 1, effect, status: 'pending', attempts: 0, availableAt: 0, lastError: null })
  const store: Pick<WorkspaceStore['Service'], 'claimOutboxEffects' | 'settleOutboxEffect'> = {
    claimOutboxEffects: ({ now, limit }) =>
      Effect.suspend(() => {
        claims.push(now)
        if (failNextClaim) {
          failNextClaim = false
          return Effect.fail(new WorkspaceStoreError({ code: 'database-unavailable', message: 'unavailable' }))
        }
        const due = rows.filter(row => row.status === 'pending' && row.availableAt <= now).slice(0, limit)
        for (const row of due) {
          row.status = 'claimed'
          row.attempts += 1
        }
        const pending = rows.filter(row => row.status === 'pending').map(row => row.availableAt)
        return Effect.succeed({
          entries: due.map(row => ({ id: row.id, attempts: row.attempts, effect: row.effect })),
          nextDueAt: pending.length === 0 ? null : Math.min(...pending),
        })
      }),
    settleOutboxEffect: ({ id, outcome }) =>
      Effect.sync(() => {
        const row = rows[id - 1]
        if (!row) return
        if (outcome._tag === 'retry') {
          row.status = 'pending'
          row.availableAt = outcome.availableAt
          row.lastError = outcome.error
        } else {
          row.status = outcome._tag
          row.lastError = outcome._tag === 'dead' ? outcome.error : null
        }
      }),
  }
  return {
    rows,
    claims,
    store,
    enqueue,
    failNextClaim: () => {
      failNextClaim = true
    },
  }
}

const wake = (delegationId: string): WorkspaceOutboxEffect => ({
  _tag: 'delegation.wake',
  delegationId: delegationId as never,
  settledAt: '2026-10-29T10:00:00Z',
})
const pump: WorkspaceOutboxEffect = { _tag: 'followUp.pump', reason: 'git-initialized' }

const handlers = (overrides: Partial<OutboxHandlers> = {}): OutboxHandlers => ({
  'delegation.wake': () => Effect.void,
  'followUp.pump': () => Effect.void,
  ...overrides,
})

const dispatcherFor = (outbox: ReturnType<typeof fakeOutbox>, options: Partial<OutboxDispatcherOptions> = {}) =>
  makeOutboxDispatcher({ store: outbox.store, ownerEpoch: 1, handlers: handlers(), ...options })

describe('outbox dispatcher', () => {
  it.effect('drains due entries in order, settles them done, and arms nothing when no entry is owed', () =>
    Effect.gen(function* () {
      const outbox = fakeOutbox()
      const seen: Array<string> = []
      outbox.enqueue(wake('dlg-1'))
      outbox.enqueue(pump)
      outbox.enqueue(wake('dlg-2'))
      const dispatcher = yield* dispatcherFor(outbox, {
        handlers: handlers({
          'delegation.wake': effect => Effect.sync(() => seen.push(effect.delegationId)),
          'followUp.pump': effect => Effect.sync(() => seen.push(effect.reason)),
        }),
      })

      yield* dispatcher.drain
      expect(seen).toEqual(['dlg-1', 'git-initialized', 'dlg-2'])
      expect(outbox.rows.map(row => row.status)).toEqual(['done', 'done', 'done'])
      expect(outbox.claims).toEqual([0, 0])

      // No polling: an idle outbox is not read again however long the app stays open.
      yield* TestClock.adjust('1 hour')
      expect(outbox.claims).toEqual([0, 0])
    }),
  )

  it.effect('retries a failing entry from the one timer at its backoff until it succeeds', () =>
    Effect.gen(function* () {
      const outbox = fakeOutbox()
      const attempts = yield* Queue.unbounded<number>()
      outbox.enqueue(wake('dlg-1'))
      const dispatcher = yield* dispatcherFor(outbox, {
        handlers: handlers({
          'delegation.wake': (_effect, entry) =>
            Queue.offer(attempts, entry.attempts).pipe(
              Effect.andThen(entry.attempts < 3 ? Effect.fail('not yet') : Effect.void),
            ),
        }),
      })

      yield* dispatcher.drain
      expect(yield* Queue.take(attempts)).toBe(1)
      expect(outbox.rows[0]).toMatchObject({ status: 'pending', availableAt: 1_000, lastError: 'handler-failed' })

      yield* TestClock.adjust(999)
      expect(outbox.claims).toEqual([0, 0])
      yield* TestClock.adjust(1)
      expect(yield* Queue.take(attempts)).toBe(2)
      yield* dispatcher.drain
      expect(outbox.rows[0]).toMatchObject({ status: 'pending', availableAt: 3_000 })

      yield* TestClock.adjust(2_000)
      expect(yield* Queue.take(attempts)).toBe(3)
      yield* dispatcher.drain
      expect(outbox.rows[0]).toMatchObject({ status: 'done', attempts: 3 })
    }),
  )

  it.effect('gives up an entry after its last attempt', () =>
    Effect.gen(function* () {
      const outbox = fakeOutbox()
      outbox.enqueue(pump)
      const dispatcher = yield* dispatcherFor(outbox, {
        maxAttempts: 2,
        backoffMs: () => 10,
        handlers: handlers({ 'followUp.pump': () => Effect.fail('broken') }),
      })

      yield* dispatcher.drain
      yield* TestClock.adjust(10)
      yield* dispatcher.drain
      expect(outbox.rows[0]).toMatchObject({ status: 'dead', attempts: 2, lastError: 'handler-failed' })
      yield* TestClock.adjust('1 hour')
      expect(outbox.rows[0]?.attempts).toBe(2)
    }),
  )

  it.effect('files one Operational log record per entry given up and reports it to the owner', () =>
    Effect.gen(function* () {
      const records: Array<Record<string, unknown>> = []
      const reported: Array<unknown> = []
      const outbox = fakeOutbox()
      outbox.enqueue(pump)
      const dispatcher = yield* dispatcherFor(outbox, {
        maxAttempts: 1,
        handlers: handlers({ 'followUp.pump': () => Effect.fail('broken') }),
        onDead: entry => Effect.sync(() => reported.push(entry)),
      })

      yield* dispatcher.drain.pipe(
        Effect.provide(
          operationalLogLoggerLayerWithSink(
            {
              emit: (level, event, fields, context) =>
                records.push({ level, ...sanitizeOperationalRecord(event, fields, context) }),
            },
            'main',
          ),
        ),
      )
      expect(reported).toEqual([{ id: 1, kind: 'followUp.pump', attempts: 1, lastError: 'handler-failed' }])
      expect(records.filter(record => record['event'] === 'workspace.outbox.dead')).toEqual([
        {
          level: 'warn',
          context: 'main',
          event: 'workspace.outbox.dead',
          kind: 'followUp.pump',
          attempts: 1,
          code: 'handler-failed',
        },
      ])
    }),
  )

  it.effect('reports the rows the claim gave up as unreadable', () =>
    Effect.gen(function* () {
      const reported: Array<unknown> = []
      let claims = 0
      const dispatcher = yield* makeOutboxDispatcher({
        ownerEpoch: 1,
        handlers: handlers(),
        onDead: entry => Effect.sync(() => reported.push(entry)),
        store: {
          claimOutboxEffects: () =>
            Effect.sync(() =>
              claims++ === 0
                ? { entries: [], abandoned: [{ id: 7, kind: 'future.kind', attempts: 1 }], nextDueAt: null }
                : { entries: [], nextDueAt: null },
            ),
          settleOutboxEffect: () => Effect.die('nothing to settle'),
        },
      })

      yield* dispatcher.drain
      expect(reported).toEqual([{ id: 7, kind: 'future.kind', attempts: 1, lastError: 'invalid-payload' }])
    }),
  )

  it.effect('runs one more pass for an entry enqueued and signalled while a pass is running', () =>
    Effect.gen(function* () {
      const outbox = fakeOutbox()
      const seen: Array<string> = []
      outbox.enqueue(wake('dlg-1'))
      const dispatcher = yield* dispatcherFor(outbox, {
        handlers: handlers({
          'delegation.wake': effect => Effect.sync(() => seen.push(effect.delegationId)),
          'followUp.pump': () =>
            Effect.sync(() => {
              seen.push('pump')
              outbox.enqueue(wake('dlg-late'))
            }),
        }),
      })
      outbox.enqueue(pump)

      yield* dispatcher.drain
      expect(seen).toEqual(['dlg-1', 'pump', 'dlg-late'])
      expect(outbox.rows.every(row => row.status === 'done')).toBe(true)
    }),
  )

  it.effect('retries a drain whose claim failed on the backoff instead of waiting for the next commit', () =>
    Effect.gen(function* () {
      const outbox = fakeOutbox()
      const ran = yield* Deferred.make<undefined>()
      outbox.enqueue(pump)
      outbox.failNextClaim()
      const dispatcher = yield* dispatcherFor(outbox, {
        handlers: handlers({ 'followUp.pump': () => Deferred.succeed(ran, undefined) }),
      })

      yield* dispatcher.drain
      expect(outbox.rows[0]?.status).toBe('pending')
      yield* TestClock.adjust(1_000)
      yield* Deferred.await(ran)
      yield* dispatcher.drain
      expect(outbox.rows[0]?.status).toBe('done')
    }),
  )

  it.effect('stops without settling the running entry and ignores later wakes', () =>
    Effect.gen(function* () {
      const outbox = fakeOutbox()
      const entered = yield* Deferred.make<undefined>()
      outbox.enqueue(pump)
      const dispatcher = yield* dispatcherFor(outbox, {
        handlers: handlers({
          'followUp.pump': () => Deferred.succeed(entered, undefined).pipe(Effect.andThen(Effect.never)),
        }),
      })

      yield* dispatcher.wake
      yield* Deferred.await(entered)
      yield* dispatcher.stop
      expect(outbox.rows[0]?.status).toBe('claimed')

      outbox.enqueue(wake('dlg-1'))
      yield* dispatcher.wake
      yield* dispatcher.drain
      expect(outbox.claims).toEqual([0])
      expect(outbox.rows[1]?.status).toBe('pending')
    }),
  )
})
