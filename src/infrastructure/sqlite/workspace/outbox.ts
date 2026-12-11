import * as DateTime from 'effect/DateTime'
import * as Effect from 'effect/Effect'
import * as Option from 'effect/Option'
import * as Schema from 'effect/Schema'
import * as SqlSchema from 'effect/sql/SqlSchema'

import type { WorkspaceStore } from '@/core/ports/workspace-store.js'
import {
  decodeInput,
  encode,
  safeError,
  storedData,
  type WorkspaceStoreContext,
} from '@/infrastructure/sqlite/workspace/store-support.js'
import {
  claimOutboxEffectsCommandSchema,
  outboxDueAtSchema,
  settleOutboxEffectCommandSchema,
  type WorkspaceOutboxEffect,
  workspaceOutboxEffectSchema,
  type WorkspaceOutboxEntry,
} from '@/shared/schemas/workspace-outbox.js'

// Row schemas of this module's queries. Columns are aliased to camelCase in SQL so a row decodes straight into them.
const workerEpochRow = Schema.Struct({ allocatedEpoch: Schema.Number, retiredEpoch: Schema.Number })
const nextDueAtRow = Schema.Struct({ nextDueAt: Schema.NullOr(Schema.Number) })
const deadCountRow = Schema.Struct({ count: Schema.Number })
// The payload stays text here: a claimed row this version cannot read is given up, not a failed claim.
const claimedEntryRow = Schema.Struct({
  id: Schema.Number,
  kind: Schema.String,
  payload: Schema.String,
  attempts: Schema.Number,
})
const settlementTargetRow = Schema.Struct({
  status: Schema.String,
  claimedBy: Schema.NullOr(Schema.Number),
  dedupeKey: Schema.NullOr(Schema.String),
})
const retiredClaimRow = Schema.Struct({ id: Schema.Number, dedupeKey: Schema.NullOr(Schema.String) })
const claimRequest = Schema.Struct({ ownerEpoch: Schema.Number, now: Schema.Number, limit: Schema.Number })

const decodeEffectPayload = Schema.decodeEffect(Schema.fromJsonString(workspaceOutboxEffectSchema))
const checkOutboxDueAt = Schema.decodeEffect(outboxDueAtSchema)
const decodeClaimCommand = decodeInput(claimOutboxEffectsCommandSchema, 'Outbox claim is invalid')
const decodeSettleCommand = decodeInput(settleOutboxEffectCommandSchema, 'Outbox settlement is invalid')

/**
 * The workspace effect outbox (ADR 0052). Commands enqueue the side effects they owe inside their own transaction;
 * the owner's dispatcher in main claims due rows, runs them and settles each one. A row is claimed by exactly one owner
 * epoch; a newer owner releases the rows an older one left claimed (see {@link releaseRetiredOutboxClaims}).
 */
export function makeOutbox(ctx: WorkspaceStoreContext) {
  const { sql, guard } = ctx

  // Queries are built once per store, over its connection.
  const findWorkerEpoch = SqlSchema.findOneOption({
    Request: Schema.Void,
    Result: workerEpochRow,
    execute: () =>
      sql`SELECT allocated_epoch AS "allocatedEpoch", retired_epoch AS "retiredEpoch" FROM workspace_worker_epoch WHERE singleton = 1`,
  })

  // An aggregate without GROUP BY always returns its one row.
  const findNextDueAt = SqlSchema.findOne({
    Request: Schema.Void,
    Result: nextDueAtRow,
    execute: () => sql`SELECT MIN(available_at) AS "nextDueAt" FROM workspace_effect_outbox WHERE status = 'pending'`,
  })

  const findDeadCount = SqlSchema.findOne({
    Request: Schema.Void,
    Result: deadCountRow,
    execute: () => sql`SELECT COUNT(*) AS "count" FROM workspace_effect_outbox WHERE status = 'dead'`,
  })

  const claimDueEntries = SqlSchema.findAll({
    Request: claimRequest,
    Result: claimedEntryRow,
    execute: ({ ownerEpoch, now, limit }) => sql`
      UPDATE workspace_effect_outbox
      SET status = 'claimed', claimed_by = ${ownerEpoch}, attempts = attempts + 1
      WHERE id IN (
        SELECT id FROM workspace_effect_outbox
        WHERE status = 'pending' AND available_at <= ${now}
        ORDER BY id LIMIT ${limit}
      )
      RETURNING id, kind, payload, attempts
    `,
  })

  const findSettlementTarget = SqlSchema.findOneOption({
    Request: Schema.Number,
    Result: settlementTargetRow,
    execute: id =>
      sql`SELECT status, claimed_by AS "claimedBy", dedupe_key AS "dedupeKey" FROM workspace_effect_outbox WHERE id = ${id}`,
  })

  const findRetiredClaims = SqlSchema.findAll({
    Request: Schema.Number,
    Result: retiredClaimRow,
    execute: ownerEpoch => sql`
      SELECT id, dedupe_key AS "dedupeKey" FROM workspace_effect_outbox
      WHERE status = 'claimed' AND (claimed_by IS NULL OR claimed_by < ${ownerEpoch})
      ORDER BY id
    `,
  })

  /**
   * Enqueues an effect inside the caller's transaction. It is due at once (`available_at = 0`): the dispatcher's clock,
   * not the command's timestamp, decides retries. A pending row with the same `dedupeKey` already covers this effect.
   */
  const enqueueOutboxEffect = Effect.fnUntraced(function* (
    effect: WorkspaceOutboxEffect,
    occurredAt: string,
    dedupeKey: string | null,
  ) {
    yield* sql`
      INSERT INTO workspace_effect_outbox (kind, payload, status, attempts, available_at, created_at, dedupe_key)
      VALUES (${effect._tag}, ${encode(effect)}, 'pending', 0, 0, ${occurredAt}, ${dedupeKey})
      ON CONFLICT DO NOTHING
    `
  })

  /**
   * Asks for one follow-up pump scan once this transaction commits. One pending request covers any number of them: the
   * scan reads every queue head and applies the hold rules itself.
   */
  const enqueueFollowUpPump = Effect.fnUntraced(function* (
    reason: Extract<WorkspaceOutboxEffect, { readonly _tag: 'followUp.pump' }>['reason'],
  ) {
    const occurredAt = DateTime.formatIso(yield* DateTime.now)
    yield* enqueueOutboxEffect({ _tag: 'followUp.pump', reason }, occurredAt, 'followUp.pump')
  })

  /**
   * Only the current owner may claim or settle: the latest allocated epoch, not yet retired. As for dispatch claims, a
   * database that never allocated an epoch accepts any epoch above the retired one.
   */
  const requireCurrentOwner = Effect.fnUntraced(function* (ownerEpoch: number) {
    const epochs = yield* findWorkerEpoch(undefined)
    const allocatedEpoch = Option.isSome(epochs) ? epochs.value.allocatedEpoch : 0
    const retiredEpoch = Option.isSome(epochs) ? epochs.value.retiredEpoch : 0
    if (ownerEpoch <= retiredEpoch || (allocatedEpoch > 0 && ownerEpoch !== allocatedEpoch))
      return yield* safeError('stale-epoch', 'Outbox work requires the current owner')
  })

  const nextDueAt = () => Effect.map(findNextDueAt(undefined), row => row.nextDueAt)

  const pendingTwin = Effect.fnUntraced(function* (dedupeKey: string | null) {
    if (dedupeKey === null) return false
    const rows =
      yield* sql`SELECT 1 FROM workspace_effect_outbox WHERE status = 'pending' AND dedupe_key = ${dedupeKey} LIMIT 1`
    return rows.length > 0
  })

  const claimOutboxEffects: WorkspaceStore['Service']['claimOutboxEffects'] = command =>
    guard(
      Effect.gen(function* () {
        const request = yield* decodeClaimCommand(command)
        return yield* sql.withTransaction(
          Effect.gen(function* () {
            yield* requireCurrentOwner(request.ownerEpoch)
            const rows = yield* claimDueEntries(request)
            const entries: Array<WorkspaceOutboxEntry> = []
            const abandoned: Array<{ readonly id: number; readonly kind: string; readonly attempts: number }> = []
            for (const row of rows.sort((left, right) => left.id - right.id)) {
              const { id } = row
              const decoded = yield* Effect.option(decodeEffectPayload(row.payload))
              // A row this version cannot read would block nothing but itself: it is given up instead of retried.
              if (decoded._tag === 'None' || decoded.value._tag !== row.kind) {
                yield* sql`UPDATE workspace_effect_outbox SET status = 'dead', last_error = 'invalid-payload' WHERE id = ${id}`
                abandoned.push({ id, kind: row.kind.slice(0, 200), attempts: row.attempts })
                continue
              }
              entries.push({ id, attempts: row.attempts, effect: decoded.value })
            }
            return { entries, ...(abandoned.length > 0 ? { abandoned } : {}), nextDueAt: yield* nextDueAt() }
          }),
        )
      }),
    )

  const settleOutboxEffect: WorkspaceStore['Service']['settleOutboxEffect'] = command =>
    guard(
      Effect.gen(function* () {
        const request = yield* decodeSettleCommand(command)
        yield* sql.withTransaction(
          Effect.gen(function* () {
            const target = yield* findSettlementTarget(request.id)
            if (Option.isNone(target)) return yield* safeError('not-found', 'Outbox entry does not exist')
            const row = target.value
            if (row.status !== 'claimed') {
              // A replayed settlement finds its row already settled.
              if (row.status === 'done' || row.status === 'dead') return
              return yield* safeError('stale-epoch', 'Outbox entry is not claimed')
            }
            // A claimed row always names its claimer; the owner epoch is at least 1, so a missing claimer never matches.
            if (row.claimedBy !== request.ownerEpoch)
              return yield* safeError('stale-epoch', 'Outbox entry belongs to another owner')
            const outcome = request.outcome
            if (outcome._tag === 'done') {
              yield* sql`UPDATE workspace_effect_outbox SET status = 'done', last_error = NULL WHERE id = ${request.id}`
              return
            }
            if (outcome._tag === 'dead') {
              yield* sql`UPDATE workspace_effect_outbox SET status = 'dead', last_error = ${outcome.error} WHERE id = ${request.id}`
              return
            }
            const twin = yield* pendingTwin(row.dedupeKey)
            // A pending row with the same key was enqueued meanwhile and covers this retry.
            if (twin)
              yield* sql`UPDATE workspace_effect_outbox SET status = 'done', last_error = ${outcome.error} WHERE id = ${request.id}`
            else
              yield* sql`
                UPDATE workspace_effect_outbox
                SET status = 'pending', claimed_by = NULL, available_at = ${outcome.availableAt}, last_error = ${outcome.error}
                WHERE id = ${request.id}
              `
          }),
        )
      }),
    )

  /**
   * Runs in owner acquisition's transaction: rows an older owner claimed but never settled are pending again (their
   * handlers are idempotent, so running one twice is safe), and settled `done` rows are dropped.
   */
  const releaseRetiredOutboxClaims = Effect.fnUntraced(function* (ownerEpoch: number) {
    yield* sql`DELETE FROM workspace_effect_outbox WHERE status = 'done'`
    let released = 0
    for (const row of yield* findRetiredClaims(ownerEpoch)) {
      if (yield* pendingTwin(row.dedupeKey)) {
        yield* sql`UPDATE workspace_effect_outbox SET status = 'done' WHERE id = ${row.id}`
        continue
      }
      yield* sql`UPDATE workspace_effect_outbox SET status = 'pending', claimed_by = NULL WHERE id = ${row.id}`
      released += 1
    }
    return released
  })

  const readOutboxDueAt: WorkspaceStore['Service']['readOutboxDueAt'] = () =>
    guard(nextDueAt().pipe(Effect.flatMap(checkOutboxDueAt), storedData))

  const countDeadOutboxEffects: WorkspaceStore['Service']['countDeadOutboxEffects'] = () =>
    guard(findDeadCount(undefined).pipe(Effect.map(row => row.count)))

  return {
    enqueueOutboxEffect,
    enqueueFollowUpPump,
    releaseRetiredOutboxClaims,
    claimOutboxEffects,
    settleOutboxEffect,
    readOutboxDueAt,
    countDeadOutboxEffects,
  }
}

export type Outbox = ReturnType<typeof makeOutbox>
