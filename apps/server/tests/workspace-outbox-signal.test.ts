import { readdirSync, readFileSync } from 'node:fs'
import { join } from 'node:path'

import type { WorkspaceStore } from '@watchtower/core/ports/workspace-store'
import { WorkspaceStoreError } from '@watchtower/shared/schemas/workspace-store'
import { describe, expect, it } from '@watchtower/test-support/effect'
import * as Effect from 'effect/Effect'

import { OUTBOX_WRITES, SCHEDULE_WRITES, withWriteSignal } from '../src/workspace/outbox-signal.js'

const storeDirectory = join(import.meta.dirname, '../../../packages/infrastructure/src/sqlite/workspace')

const fakeStore = (failing: ReadonlySet<string> = new Set()) =>
  new Proxy({} as WorkspaceStore['Service'], {
    get: (_target, key) =>
      typeof key === 'string'
        ? () =>
            failing.has(key)
              ? Effect.fail(new WorkspaceStoreError({ code: 'database-unavailable', message: 'unavailable' }))
              : Effect.succeed(undefined)
        : undefined,
  })

const call = (store: WorkspaceStore['Service'], operation: string) =>
  (Reflect.get(store, operation) as () => Effect.Effect<unknown, WorkspaceStoreError>)()

describe('workspace outbox signal', () => {
  it.effect('wakes the outbox once after every outbox-writing operation commits', () =>
    Effect.gen(function* () {
      for (const operation of OUTBOX_WRITES) {
        let signals = 0
        const store = withWriteSignal(
          fakeStore(),
          OUTBOX_WRITES,
          Effect.sync(() => (signals += 1)),
        )
        yield* call(store, operation)
        expect([operation, signals]).toEqual([operation, 1])
      }
    }),
  )

  it.effect('stays silent when the write failed, and for operations that never write the outbox', () =>
    Effect.gen(function* () {
      let signals = 0
      const signal = Effect.sync(() => (signals += 1))
      const failing = withWriteSignal(fakeStore(new Set(OUTBOX_WRITES)), OUTBOX_WRITES, signal)
      for (const operation of OUTBOX_WRITES) yield* Effect.flip(call(failing, operation))
      const store = withWriteSignal(fakeStore(), OUTBOX_WRITES, signal)
      for (const operation of [
        'beginRun',
        'claimDispatch',
        'setDelegationWake',
        'claimOutboxEffects',
        'settleOutboxEffect',
      ])
        yield* call(store, operation)
      expect(signals).toBe(0)
    }),
  )

  it('lists every store operation that writes a schedule', () => {
    const callers = readdirSync(storeDirectory).filter(
      file =>
        file.endsWith('.ts') && readFileSync(join(storeDirectory, file), 'utf8').includes('yield* writeSchedule('),
    )
    expect(callers).toEqual(['automations.ts', 'director.ts'])
    expect(SCHEDULE_WRITES).toEqual(['saveDirectorSettings', 'saveAutomation', 'deleteAutomation'])
  })

  it('lists every store operation that enqueues outbox entries', () => {
    // A new call site means a new outbox-writing operation: add it to OUTBOX_WRITES, then update
    // this table. Each producer is reached only from those operations or from acquireOwnerEpoch,
    // which the startup sweep covers.
    const producers = /\b(enqueueOutboxEffect|enqueueFollowUpPump|enqueueWake)\(/g
    const callSites = Object.fromEntries(
      readdirSync(storeDirectory)
        .filter(file => file.endsWith('.ts'))
        .map(file => [file, readFileSync(join(storeDirectory, file), 'utf8').match(producers)?.length ?? 0] as const)
        .filter(([, count]) => count > 0),
    )
    expect(callSites).toEqual({
      // settleDelegation; enqueueWake itself calls enqueueOutboxEffect.
      'delegations.ts': 2,
      // approveDirectorProposal.
      'director.ts': 1,
      // enqueueFollowUpPump calls enqueueOutboxEffect.
      'outbox.ts': 1,
      // releaseGitInitialization.
      'projects.ts': 1,
      // claimSchedule and startAutomation.
      'schedules.ts': 1,
      // releaseSideChatBringBacks, reached from failDispatch and from owner acquisition.
      'side-chats.ts': 1,
      // acquireOwnerEpoch: a promoted wake that never launched.
      'worker-recovery.ts': 1,
    })
    expect([...OUTBOX_WRITES].sort()).toEqual([
      'approveDirectorProposal',
      'claimSchedule',
      'failDispatch',
      'releaseGitInitialization',
      'settleDelegation',
      'startAutomation',
    ])
  })
})
