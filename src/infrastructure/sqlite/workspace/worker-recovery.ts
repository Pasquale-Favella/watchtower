import * as Effect from 'effect/Effect'
import * as Option from 'effect/Option'
import * as Schema from 'effect/Schema'
import * as SqlSchema from 'effect/sql/SqlSchema'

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
  encode,
  orInvalidData,
  safeError,
  storedData,
  timestampSchema,
  type WorkspaceStoreContext,
} from '@/infrastructure/sqlite/workspace/store-support.js'
import {
  ownerEpochAcquisitionSchema,
  requestResponseIntentSchema,
  steerIntentSchema,
} from '@/shared/schemas/workspace-store.js'

const isTimestamp = Schema.is(timestampSchema)

// Row schemas of this module's queries. Columns are aliased to camelCase in SQL so a row decodes straight into them.
// Run payloads stay text and go through `decodeRun`, so a corrupt Run keeps failing as it always did.
const delegationIdRow = Schema.Struct({ delegationId: Schema.String })
const orphanDispatchRow = Schema.Struct({ runId: Schema.String, payload: Schema.String })
const pendingResponseRow = Schema.Struct({
  runId: Schema.String,
  requestId: Schema.String,
  intent: Schema.fromJsonString(requestResponseIntentSchema),
  runPayload: Schema.String,
})
const pendingSteerRow = Schema.Struct({
  commandId: Schema.String,
  intent: Schema.fromJsonString(steerIntentSchema),
  runPayload: Schema.String,
})
const ownedDispatchRow = Schema.Struct({
  runId: Schema.String,
  state: Schema.String,
  ownerEpoch: Schema.Number,
  payload: Schema.String,
})
const dispatchOwnerRow = Schema.Struct({ ownerEpoch: Schema.NullOr(Schema.Number) })
const workerEpochRow = Schema.Struct({ allocatedEpoch: Schema.Number, retiredEpoch: Schema.Number })
// Epochs are read as text so a value beyond the safe integer range is caught instead of rounded.
const epochCounterRow = Schema.Struct({
  allocatedEpoch: Schema.String,
  retiredEpoch: Schema.String,
  persistedEpoch: Schema.String,
})
const safeEpochValue = Schema.Number.check(
  Schema.isInt(),
  Schema.isGreaterThanOrEqualTo(0),
  Schema.isLessThanOrEqualTo(Number.MAX_SAFE_INTEGER),
)
const checkSafeEpoch = Schema.decodeEffect(safeEpochValue)
const checkOwnerEpochAcquisition = Schema.decodeEffect(ownerEpochAcquisitionSchema)
const invalidStoredEpoch = 'Stored workspace owner epoch is invalid'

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

  // Queries are built once per store, over its connection.
  const findLostWakeDelegationIds = SqlSchema.findAll({
    Request: Schema.String,
    Result: delegationIdRow,
    execute: runId =>
      sql`SELECT delegation_id AS "delegationId" FROM workspace_message WHERE run_id = ${runId} AND origin = 'delegation' AND delegation_id IS NOT NULL`,
  })

  const findOrphanDispatches = SqlSchema.findAll({
    Request: Schema.Void,
    Result: orphanDispatchRow,
    execute: () => sql`
      SELECT i.run_id AS "runId", r.payload FROM workspace_dispatch_intent i JOIN workspace_agent_run r ON r.id = i.run_id
      WHERE i.state = 'pending' AND i.owner_epoch IS NULL
    `,
  })

  const findPendingResponses = SqlSchema.findAll({
    Request: Schema.Number,
    Result: pendingResponseRow,
    execute: replacedEpoch => sql`
      SELECT i.run_id AS "runId", i.request_id AS "requestId", i.payload AS intent, r.payload AS "runPayload"
      FROM workspace_request_response_intent i JOIN workspace_agent_run r ON r.id = i.run_id
      WHERE i.state = 'pending' AND json_extract(i.payload, '$.ownerEpoch') <= ${replacedEpoch}
    `,
  })

  const findPendingSteers = SqlSchema.findAll({
    Request: Schema.Number,
    Result: pendingSteerRow,
    execute: replacedEpoch => sql`
      SELECT i.command_id AS "commandId", i.payload AS intent, r.payload AS "runPayload"
      FROM workspace_steer_intent i JOIN workspace_agent_run r ON r.id = i.run_id
      WHERE i.state = 'pending' AND json_extract(i.payload, '$.ownerEpoch') <= ${replacedEpoch}
    `,
  })

  const findOwnedDispatches = SqlSchema.findAll({
    Request: Schema.Number,
    Result: ownedDispatchRow,
    execute: replacedEpoch =>
      sql`SELECT i.run_id AS "runId", i.state, i.owner_epoch AS "ownerEpoch", r.payload FROM workspace_dispatch_intent i JOIN workspace_agent_run r ON r.id = i.run_id WHERE i.owner_epoch <= ${replacedEpoch} AND i.state IN ('claimed', 'accepted')`,
  })

  const findDispatchOwner = SqlSchema.findOneOption({
    Request: Schema.String,
    Result: dispatchOwnerRow,
    execute: runId => sql`SELECT owner_epoch AS "ownerEpoch" FROM workspace_dispatch_intent WHERE run_id = ${runId}`,
  })

  const findWorkerEpoch = SqlSchema.findOneOption({
    Request: Schema.Void,
    Result: workerEpochRow,
    execute: () =>
      sql`SELECT allocated_epoch AS "allocatedEpoch", retired_epoch AS "retiredEpoch" FROM workspace_worker_epoch WHERE singleton = 1`,
  })

  const findEpochCounters = SqlSchema.findOneOption({
    Request: Schema.Void,
    Result: epochCounterRow,
    execute: () => sql`
      SELECT CAST(allocated_epoch AS TEXT) AS "allocatedEpoch",
        CAST(retired_epoch AS TEXT) AS "retiredEpoch",
        CAST(MAX(
          COALESCE((SELECT MAX(owner_epoch) FROM workspace_dispatch_intent), 0),
          COALESCE((SELECT MAX(CAST(json_extract(payload, '$.ownerEpoch') AS INTEGER)) FROM workspace_request_response_intent WHERE json_valid(payload)), 0),
          COALESCE((SELECT MAX(CAST(json_extract(payload, '$.ownerEpoch') AS INTEGER)) FROM workspace_steer_intent WHERE json_valid(payload)), 0)
        ) AS TEXT) AS "persistedEpoch"
      FROM workspace_worker_epoch WHERE singleton = 1
    `,
  })

  // Promotion removes a wake from the follow-up queue, so a promoted wake Run that never launched leaves its wake owed but
  // no longer queued. The wake stays `pending`; counting the lost delivery gives recovery a new command id, so its
  // re-enqueue is not swallowed by the stored receipt of the first one. The re-delivery is owed through the outbox.
  const recordLostWakeDelivery = Effect.fnUntraced(function* (
    runId: string,
    parentTaskId: string,
    recoveredAt: string,
  ) {
    for (const { delegationId } of yield* findLostWakeDelegationIds(runId)) {
      const record = yield* loadDelegation(delegationId)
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
    for (const { runId, payload } of yield* findOrphanDispatches(undefined)) {
      const failedRun = yield* transition(yield* decodeRun(payload), 'failed', recoveredAt, {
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
    for (const row of yield* findPendingResponses(replacedEpoch).pipe(storedData)) {
      const { intent } = row
      const run = yield* decodeRun(row.runPayload)
      const recovered = {
        ...intent,
        state: 'uncertain',
        delivery: { outcome: 'uncertain' },
        recoveryReason: 'worker-replaced',
      }
      yield* sql`UPDATE workspace_request_response_intent SET state = 'uncertain', payload = ${encode(recovered)} WHERE run_id = ${row.runId} AND request_id = ${row.requestId}`
      yield* appendEvent(run, 'requestResponseSettled', recoveredAt, {
        requestId: row.requestId,
        outcome: 'uncertain',
        reason: 'worker-replaced',
      })
    }
    for (const row of yield* findPendingSteers(replacedEpoch).pipe(storedData)) {
      const { intent } = row
      const run = yield* decodeRun(row.runPayload)
      const recovered = {
        ...intent,
        state: 'uncertain',
        delivery: { outcome: 'uncertain' },
        recoveryReason: 'worker-replaced',
      }
      yield* sql`UPDATE workspace_steer_intent SET state = 'uncertain', payload = ${encode(recovered)} WHERE command_id = ${row.commandId}`
      yield* appendEvent(run, 'steerSettled', recoveredAt, {
        commandId: row.commandId,
        outcome: 'uncertain',
        reason: 'worker-replaced',
      })
    }
    yield* sql`UPDATE workspace_driver_request_state SET state = 'expired' WHERE state = 'pending' AND run_id IN (SELECT run_id FROM workspace_dispatch_intent WHERE owner_epoch <= ${replacedEpoch})`
    let recovered = 0
    for (const row of yield* findOwnedDispatches(replacedEpoch)) {
      const current = yield* decodeRun(row.payload)
      if (current.status === 'completed' || current.status === 'failed' || current.status === 'interrupted') {
        yield* syncDelegationLiveState(current)
        yield* sql`UPDATE workspace_dispatch_intent SET state = 'settled' WHERE run_id = ${row.runId} AND owner_epoch = ${row.ownerEpoch}`
        continue
      }
      const status = row.state === 'claimed' ? 'uncertain' : 'recoveryRequired'
      const run = yield* transition(current, status, recoveredAt)
      yield* persistRun(run)
      yield* syncDelegationLiveState(run)
      yield* sql`UPDATE workspace_dispatch_intent SET state = 'recoveryRequired' WHERE run_id = ${row.runId} AND owner_epoch = ${row.ownerEpoch}`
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
            const owner = yield* findDispatchOwner(runId)
            if (Option.isNone(owner)) return yield* safeError('not-found', 'Dispatch intent does not exist')
            // An unclaimed intent has no owner; the requested epoch is at least 1, so it never matches.
            if (owner.value.ownerEpoch !== ownerEpoch)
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
            const epochs = yield* findWorkerEpoch(undefined)
            if (
              Option.isNone(epochs) ||
              epochs.value.allocatedEpoch !== ownerEpoch ||
              ownerEpoch <= epochs.value.retiredEpoch
            )
              return yield* safeError('stale-epoch', 'Execution cleanup requires the current owner')
            yield* sql`UPDATE workspace_dispatch_intent SET state = 'settled'
          WHERE owner_epoch <= ${epochs.value.retiredEpoch} AND state IN ('uncertain', 'recoveryRequired')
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
        if (!isTimestamp(recoveredAt))
          return yield* Effect.fail(safeError('invalid-data', 'Owner epoch recovery timestamp is invalid'))
        return yield* sql.withTransaction(
          Effect.gen(function* () {
            const counters = yield* findEpochCounters(undefined).pipe(orInvalidData(invalidStoredEpoch))
            if (Option.isNone(counters)) return yield* Effect.fail(safeError('invalid-data', invalidStoredEpoch))
            const allocatedEpoch = Number(counters.value.allocatedEpoch)
            const retiredEpoch = Number(counters.value.retiredEpoch)
            const persistedEpoch = Number(counters.value.persistedEpoch)
            for (const epoch of [allocatedEpoch, retiredEpoch, persistedEpoch])
              yield* checkSafeEpoch(epoch).pipe(orInvalidData(invalidStoredEpoch))
            const previousEpoch = Math.max(allocatedEpoch, retiredEpoch, persistedEpoch)
            if (previousEpoch >= Number.MAX_SAFE_INTEGER)
              return yield* Effect.fail(safeError('invalid-data', invalidStoredEpoch))
            const ownerEpoch = previousEpoch + 1
            yield* sql`UPDATE workspace_worker_epoch SET allocated_epoch = ${ownerEpoch} WHERE singleton = 1`
            const recoveredCount =
              previousEpoch === 0 ? 0 : yield* recoverWorkerInTransaction(previousEpoch, recoveredAt)
            if (previousEpoch > 0) yield* failUnclaimedDispatches(previousEpoch, recoveredAt)
            // Outbox rows an older owner claimed but never settled run again under this one.
            yield* releaseRetiredOutboxClaims(ownerEpoch)
            return yield* checkOwnerEpochAcquisition({ ownerEpoch, recoveredCount }).pipe(
              orInvalidData('Workspace owner epoch acquisition failed validation'),
            )
          }),
        )
      }),
    )
  })

  return { releaseDispatchAfterCleanup, releaseRetiredDispatches, recoverWorker, acquireOwnerEpoch }
}

export type WorkerRecovery = ReturnType<typeof makeWorkerRecovery>
