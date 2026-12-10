import * as DateTime from 'effect/DateTime'
import * as Effect from 'effect/Effect'
import * as Schema from 'effect/Schema'

import type { WorkspaceStore } from '@/core/ports/workspace-store.js'
import {
  decodeJson,
  encode,
  safeError,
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

const decodeEffect = decodeJson(workspaceOutboxEffectSchema)

/**
 * The workspace effect outbox (ADR 0052). Commands enqueue the side effects they owe inside their own transaction;
 * the owner's dispatcher in main claims due rows, runs them and settles each one. A row is claimed by exactly one owner
 * epoch; a newer owner releases the rows an older one left claimed (see {@link releaseRetiredOutboxClaims}).
 */
export function makeOutbox(ctx: WorkspaceStoreContext) {
  const { sql, guard } = ctx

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
    const rows = yield* sql`SELECT allocated_epoch, retired_epoch FROM workspace_worker_epoch WHERE singleton = 1`
    const allocatedEpoch = Number(rows[0]?.allocated_epoch ?? 0)
    if (ownerEpoch <= Number(rows[0]?.retired_epoch ?? 0) || (allocatedEpoch > 0 && ownerEpoch !== allocatedEpoch))
      return yield* safeError('stale-epoch', 'Outbox work requires the current owner')
  })

  const nextDueAt = Effect.fnUntraced(function* () {
    const rows =
      yield* sql`SELECT MIN(available_at) AS next_due_at FROM workspace_effect_outbox WHERE status = 'pending'`
    const value = rows[0]?.next_due_at
    return value === null || value === undefined ? null : Number(value)
  })

  const pendingTwin = Effect.fnUntraced(function* (dedupeKey: unknown) {
    if (dedupeKey === null || dedupeKey === undefined) return false
    const rows =
      yield* sql`SELECT 1 FROM workspace_effect_outbox WHERE status = 'pending' AND dedupe_key = ${String(dedupeKey)} LIMIT 1`
    return rows.length > 0
  })

  const claimOutboxEffects: WorkspaceStore['Service']['claimOutboxEffects'] = command =>
    guard(
      Effect.gen(function* () {
        const request = yield* Schema.decodeUnknownEffect(claimOutboxEffectsCommandSchema)(command).pipe(
          Effect.mapError(() => safeError('invalid-data', 'Outbox claim is invalid')),
        )
        return yield* sql.withTransaction(
          Effect.gen(function* () {
            yield* requireCurrentOwner(request.ownerEpoch)
            const rows = yield* sql`
              UPDATE workspace_effect_outbox
              SET status = 'claimed', claimed_by = ${request.ownerEpoch}, attempts = attempts + 1
              WHERE id IN (
                SELECT id FROM workspace_effect_outbox
                WHERE status = 'pending' AND available_at <= ${request.now}
                ORDER BY id LIMIT ${request.limit}
              )
              RETURNING id, kind, payload, attempts
            `
            const entries: Array<WorkspaceOutboxEntry> = []
            for (const row of [...rows].sort((left, right) => Number(left.id) - Number(right.id))) {
              const id = Number(row.id)
              const decoded = yield* Effect.option(decodeEffect(String(row.payload)))
              // A row this version cannot read would block nothing but itself: it is given up instead of retried.
              if (decoded._tag === 'None' || decoded.value._tag !== row.kind) {
                yield* sql`UPDATE workspace_effect_outbox SET status = 'dead', last_error = 'invalid-payload' WHERE id = ${id}`
                continue
              }
              entries.push({ id, attempts: Number(row.attempts), effect: decoded.value })
            }
            return { entries, nextDueAt: yield* nextDueAt() }
          }),
        )
      }),
    )

  const settleOutboxEffect: WorkspaceStore['Service']['settleOutboxEffect'] = command =>
    guard(
      Effect.gen(function* () {
        const request = yield* Schema.decodeUnknownEffect(settleOutboxEffectCommandSchema)(command).pipe(
          Effect.mapError(() => safeError('invalid-data', 'Outbox settlement is invalid')),
        )
        yield* sql.withTransaction(
          Effect.gen(function* () {
            const rows =
              yield* sql`SELECT status, claimed_by, dedupe_key FROM workspace_effect_outbox WHERE id = ${request.id}`
            const row = rows[0]
            if (!row) return yield* safeError('not-found', 'Outbox entry does not exist')
            if (row.status !== 'claimed') {
              // A replayed settlement finds its row already settled.
              if (row.status === 'done' || row.status === 'dead') return
              return yield* safeError('stale-epoch', 'Outbox entry is not claimed')
            }
            if (Number(row.claimed_by) !== request.ownerEpoch)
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
            const twin = yield* pendingTwin(row.dedupe_key)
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
    const claimed = yield* sql`
      SELECT id, dedupe_key FROM workspace_effect_outbox
      WHERE status = 'claimed' AND (claimed_by IS NULL OR claimed_by < ${ownerEpoch})
      ORDER BY id
    `
    let released = 0
    for (const row of claimed) {
      if (yield* pendingTwin(row.dedupe_key)) {
        yield* sql`UPDATE workspace_effect_outbox SET status = 'done' WHERE id = ${Number(row.id)}`
        continue
      }
      yield* sql`UPDATE workspace_effect_outbox SET status = 'pending', claimed_by = NULL WHERE id = ${Number(row.id)}`
      released += 1
    }
    return released
  })

  const readOutboxDueAt: WorkspaceStore['Service']['readOutboxDueAt'] = () =>
    guard(
      Effect.flatMap(nextDueAt(), value =>
        Schema.decodeUnknownEffect(outboxDueAtSchema)(value).pipe(
          Effect.mapError(() => safeError('invalid-data', 'Stored workspace data failed validation')),
        ),
      ),
    )

  return {
    enqueueOutboxEffect,
    enqueueFollowUpPump,
    releaseRetiredOutboxClaims,
    claimOutboxEffects,
    settleOutboxEffect,
    readOutboxDueAt,
  }
}

export type Outbox = ReturnType<typeof makeOutbox>
