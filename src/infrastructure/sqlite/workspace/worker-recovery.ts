import * as Effect from 'effect/Effect'
import * as Schema from 'effect/Schema'

import { WorkspaceStore } from '@/core/ports/workspace-store.js'
import type { Delegations } from '@/infrastructure/sqlite/workspace/delegations.js'
import {
  appendEvent,
  decodeRun,
  decodeWorkerEpoch,
  persistRun,
  transition,
} from '@/infrastructure/sqlite/workspace/execution-records.js'
import type { Outbox } from '@/infrastructure/sqlite/workspace/outbox.js'
import type { SideChats } from '@/infrastructure/sqlite/workspace/side-chats.js'
import {
  decodeJson,
  encode,
  safeError,
  timestampSchema,
  type WorkspaceStoreContext,
} from '@/infrastructure/sqlite/workspace/store-support.js'
import {
  ownerEpochAcquisitionSchema,
  requestResponseIntentSchema,
  steerIntentSchema,
} from '@/shared/schemas/workspace-store.js'

export function makeWorkerRecovery(
  ctx: WorkspaceStoreContext,
  deps: Pick<Delegations, 'enqueueWake' | 'loadDelegation' | 'saveDelegation' | 'syncDelegationLiveState'> &
    Pick<SideChats, 'releaseSideChatBringBacks'> &
    Pick<Outbox, 'releaseRetiredOutboxClaims'>,
) {
  const { sql, guard } = ctx
  const {
    enqueueWake,
    loadDelegation,
    saveDelegation,
    syncDelegationLiveState,
    releaseSideChatBringBacks,
    releaseRetiredOutboxClaims,
  } = deps

  // Promotion removes a wake from the follow-up queue, so a promoted wake Run that never launched leaves its wake owed but
  // no longer queued. The wake stays `pending`; counting the lost delivery gives recovery a new command id, so its
  // re-enqueue is not swallowed by the stored receipt of the first one. The re-delivery is owed through the outbox.
  const recordLostWakeDelivery = Effect.fnUntraced(function* (
    runId: string,
    parentTaskId: string,
    recoveredAt: string,
  ) {
    const messages =
      yield* sql`SELECT delegation_id FROM workspace_message WHERE run_id = ${runId} AND origin = 'delegation' AND delegation_id IS NOT NULL`
    for (const message of messages) {
      const record = yield* loadDelegation(String(message.delegation_id))
      if (!record || record.parentTaskId !== parentTaskId || record.wakeState !== 'pending' || !record.settledAt)
        continue
      yield* saveDelegation({ ...record, wakeAttempts: (record.wakeAttempts ?? 0) + 1 })
      yield* enqueueWake(record.id, record.settledAt, recoveredAt)
    }
  })

  // A Run begun but never claimed has no owner left to launch it once a new owner takes over, and it would fence its
  // Conversation forever. It never reached a driver, so it fails as a launch failure, as a never-claimed Delegated Task
  // does. Only owner acquisition runs this, before the new owner can begin a Run of its own.
  const failUnclaimedDispatches = Effect.fnUntraced(function* (replacedEpoch: number, recoveredAt: string) {
    const orphans = yield* sql`
      SELECT i.run_id, r.payload FROM workspace_dispatch_intent i JOIN workspace_agent_run r ON r.id = i.run_id
      WHERE i.state = 'pending' AND i.owner_epoch IS NULL
    `
    for (const row of orphans) {
      const runId = String(row.run_id)
      const failedRun = yield* transition(yield* decodeRun(String(row.payload)), 'failed', recoveredAt, {
        failure: 'launch-failed',
      })
      yield* persistRun(failedRun)
      yield* syncDelegationLiveState(failedRun)
      yield* sql`UPDATE workspace_dispatch_intent SET state = 'failed', owner_epoch = ${replacedEpoch} WHERE run_id = ${runId}`
      yield* recordLostWakeDelivery(runId, failedRun.taskId, recoveredAt)
      yield* releaseSideChatBringBacks(runId)
      yield* appendEvent(failedRun, 'runFailed', recoveredAt, { reason: 'launch-failed' })
    }
  })

  const recoverWorkerInTransaction = Effect.fnUntraced(function* (replacedEpoch: number, recoveredAt: string) {
    yield* sql`UPDATE workspace_worker_epoch SET retired_epoch = MAX(retired_epoch, ${replacedEpoch}) WHERE singleton = 1`
    const responseRows = yield* sql`
              SELECT i.run_id, i.request_id, i.payload, r.payload AS run_payload
              FROM workspace_request_response_intent i JOIN workspace_agent_run r ON r.id = i.run_id
              WHERE i.state = 'pending' AND json_extract(i.payload, '$.ownerEpoch') <= ${replacedEpoch}
            `
    for (const row of responseRows) {
      const intent = yield* decodeJson(requestResponseIntentSchema)(String(row.payload))
      const run = yield* decodeRun(String(row.run_payload))
      const recovered = {
        ...intent,
        state: 'uncertain',
        delivery: { outcome: 'uncertain' },
        recoveryReason: 'worker-replaced',
      }
      yield* sql`UPDATE workspace_request_response_intent SET state = 'uncertain', payload = ${encode(recovered)} WHERE run_id = ${row.run_id} AND request_id = ${row.request_id}`
      yield* appendEvent(run, 'requestResponseSettled', recoveredAt, {
        requestId: row.request_id,
        outcome: 'uncertain',
        reason: 'worker-replaced',
      })
    }
    const steerRows = yield* sql`
              SELECT i.command_id, i.payload, r.payload AS run_payload
              FROM workspace_steer_intent i JOIN workspace_agent_run r ON r.id = i.run_id
              WHERE i.state = 'pending' AND json_extract(i.payload, '$.ownerEpoch') <= ${replacedEpoch}
            `
    for (const row of steerRows) {
      const intent = yield* decodeJson(steerIntentSchema)(String(row.payload))
      const run = yield* decodeRun(String(row.run_payload))
      const recovered = {
        ...intent,
        state: 'uncertain',
        delivery: { outcome: 'uncertain' },
        recoveryReason: 'worker-replaced',
      }
      yield* sql`UPDATE workspace_steer_intent SET state = 'uncertain', payload = ${encode(recovered)} WHERE command_id = ${row.command_id}`
      yield* appendEvent(run, 'steerSettled', recoveredAt, {
        commandId: row.command_id,
        outcome: 'uncertain',
        reason: 'worker-replaced',
      })
    }
    yield* sql`UPDATE workspace_driver_request_state SET state = 'expired' WHERE state = 'pending' AND run_id IN (SELECT run_id FROM workspace_dispatch_intent WHERE owner_epoch <= ${replacedEpoch})`
    const intents =
      yield* sql`SELECT i.run_id, i.state, i.owner_epoch, r.payload FROM workspace_dispatch_intent i JOIN workspace_agent_run r ON r.id = i.run_id WHERE i.owner_epoch <= ${replacedEpoch} AND i.state IN ('claimed', 'accepted')`
    let recovered = 0
    for (const row of intents as Array<Record<string, unknown>>) {
      const current = yield* decodeRun(String(row.payload))
      if (current.status === 'completed' || current.status === 'failed' || current.status === 'interrupted') {
        yield* syncDelegationLiveState(current)
        yield* sql`UPDATE workspace_dispatch_intent SET state = 'settled' WHERE run_id = ${String(row.run_id)} AND owner_epoch = ${Number(row.owner_epoch)}`
        continue
      }
      const status = row.state === 'claimed' ? 'uncertain' : 'recoveryRequired'
      const run = yield* transition(current, status, recoveredAt)
      yield* persistRun(run)
      yield* syncDelegationLiveState(run)
      yield* sql`UPDATE workspace_dispatch_intent SET state = 'recoveryRequired' WHERE run_id = ${String(row.run_id)} AND owner_epoch = ${Number(row.owner_epoch)}`
      yield* appendEvent(run, row.state === 'claimed' ? 'runUncertain' : 'runRecoveryRequired', recoveredAt, {
        replacedEpoch,
      })
      recovered += 1
    }
    return recovered
  })

  const releaseDispatchAfterCleanup: WorkspaceStore['Service']['releaseDispatchAfterCleanup'] = (runId, ownerEpoch) =>
    guard(
      Effect.gen(function* () {
        yield* decodeWorkerEpoch(ownerEpoch)
        yield* sql.withTransaction(
          Effect.gen(function* () {
            const rows = yield* sql`SELECT owner_epoch FROM workspace_dispatch_intent WHERE run_id = ${runId}`
            if (!rows[0]) return yield* safeError('not-found', 'Dispatch intent does not exist')
            if (Number(rows[0].owner_epoch) !== ownerEpoch)
              return yield* safeError('stale-epoch', 'Dispatch cleanup belongs to another owner')
            yield* sql`UPDATE workspace_dispatch_intent SET state = 'settled'
          WHERE run_id = ${runId} AND owner_epoch = ${ownerEpoch} AND state IN ('uncertain', 'recoveryRequired')
          AND run_id IN (SELECT id FROM workspace_agent_run WHERE status IN ('uncertain', 'recoveryRequired'))`
          }),
        )
      }),
    )

  const releaseRetiredDispatches: WorkspaceStore['Service']['releaseRetiredDispatches'] = ownerEpoch =>
    guard(
      Effect.gen(function* () {
        yield* decodeWorkerEpoch(ownerEpoch)
        yield* sql.withTransaction(
          Effect.gen(function* () {
            const rows =
              yield* sql`SELECT allocated_epoch, retired_epoch FROM workspace_worker_epoch WHERE singleton = 1`
            if (Number(rows[0]?.allocated_epoch) !== ownerEpoch || ownerEpoch <= Number(rows[0]?.retired_epoch))
              return yield* safeError('stale-epoch', 'Execution cleanup requires the current owner')
            yield* sql`UPDATE workspace_dispatch_intent SET state = 'settled'
          WHERE owner_epoch <= ${Number(rows[0].retired_epoch)} AND state IN ('uncertain', 'recoveryRequired')
          AND run_id IN (SELECT id FROM workspace_agent_run WHERE status IN ('uncertain', 'recoveryRequired'))`
          }),
        )
      }),
    )

  const recoverWorker = (replacedEpoch: number, recoveredAt: string) =>
    guard(
      Effect.gen(function* () {
        yield* decodeWorkerEpoch(replacedEpoch)
        return yield* sql.withTransaction(recoverWorkerInTransaction(replacedEpoch, recoveredAt))
      }),
    )

  const acquireOwnerEpoch = Effect.fn('WorkspaceStore.acquireOwnerEpoch')(function* (recoveredAt: string) {
    return yield* guard(
      Effect.gen(function* () {
        if (!Schema.is(timestampSchema)(recoveredAt))
          return yield* Effect.fail(safeError('invalid-data', 'Owner epoch recovery timestamp is invalid'))
        return yield* sql.withTransaction(
          Effect.gen(function* () {
            const rows = yield* sql`
              SELECT CAST(allocated_epoch AS TEXT) AS allocated_epoch,
                CAST(retired_epoch AS TEXT) AS retired_epoch,
                CAST(MAX(
                  COALESCE((SELECT MAX(owner_epoch) FROM workspace_dispatch_intent), 0),
                  COALESCE((SELECT MAX(CAST(json_extract(payload, '$.ownerEpoch') AS INTEGER)) FROM workspace_request_response_intent WHERE json_valid(payload)), 0),
                  COALESCE((SELECT MAX(CAST(json_extract(payload, '$.ownerEpoch') AS INTEGER)) FROM workspace_steer_intent WHERE json_valid(payload)), 0)
                ) AS TEXT) AS persisted_epoch
              FROM workspace_worker_epoch WHERE singleton = 1
            `
            const allocatedEpoch = Number(rows[0]?.allocated_epoch)
            const retiredEpoch = Number(rows[0]?.retired_epoch)
            const persistedEpoch = Number(rows[0]?.persisted_epoch)
            const safeEpochValue = Schema.Number.check(
              Schema.isInt(),
              Schema.isGreaterThanOrEqualTo(0),
              Schema.isLessThanOrEqualTo(Number.MAX_SAFE_INTEGER),
            )
            for (const epoch of [allocatedEpoch, retiredEpoch, persistedEpoch])
              yield* Schema.decodeUnknownEffect(safeEpochValue)(epoch).pipe(
                Effect.mapError(() => safeError('invalid-data', 'Stored workspace owner epoch is invalid')),
              )
            const previousEpoch = Math.max(allocatedEpoch, retiredEpoch, persistedEpoch)
            if (previousEpoch >= Number.MAX_SAFE_INTEGER)
              return yield* Effect.fail(safeError('invalid-data', 'Stored workspace owner epoch is invalid'))
            const ownerEpoch = previousEpoch + 1
            yield* sql`UPDATE workspace_worker_epoch SET allocated_epoch = ${ownerEpoch} WHERE singleton = 1`
            const recoveredCount =
              previousEpoch === 0 ? 0 : yield* recoverWorkerInTransaction(previousEpoch, recoveredAt)
            if (previousEpoch > 0) yield* failUnclaimedDispatches(previousEpoch, recoveredAt)
            // Outbox rows an older owner claimed but never settled run again under this one.
            yield* releaseRetiredOutboxClaims(ownerEpoch)
            return yield* Schema.decodeUnknownEffect(ownerEpochAcquisitionSchema)({ ownerEpoch, recoveredCount }).pipe(
              Effect.mapError(() => safeError('invalid-data', 'Workspace owner epoch acquisition failed validation')),
            )
          }),
        )
      }),
    )
  })

  return { releaseDispatchAfterCleanup, releaseRetiredDispatches, recoverWorker, acquireOwnerEpoch }
}

export type WorkerRecovery = ReturnType<typeof makeWorkerRecovery>
