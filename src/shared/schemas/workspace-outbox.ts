import * as Schema from 'effect/Schema'

import { delegationIdSchema } from '@/shared/schemas/delegation.js'
import { settleDelegationCommandSchema, workerEpochSchema } from '@/shared/schemas/workspace-store.js'

/**
 * The workspace effect outbox (ADR 0052): side effects a store command owes after it commits, written in the same
 * transaction as the command. Each effect is a tagged payload; the tag is stored in the `kind` column and the whole
 * effect as JSON in `payload`. Both are a stored format: add tags and optional fields, never rename or tighten them.
 */

const timestamp = settleDelegationCommandSchema.fields.occurredAt
const millis = Schema.Number.check(
  Schema.isInt(),
  Schema.isGreaterThanOrEqualTo(0),
  Schema.isLessThanOrEqualTo(Number.MAX_SAFE_INTEGER),
)

/** A settled Delegation owes its parent a wake: queue it in the parent Conversation's follow-up queue. */
export const delegationWakeEffectSchema = Schema.TaggedStruct('delegation.wake', {
  delegationId: delegationIdSchema,
  /** The settlement that owes the wake; a later resume settles again and owes its own. */
  settledAt: timestamp,
})

/** Queued follow-ups may have become promotable; the follow-up pump scans once and applies its hold rules. */
export const followUpPumpEffectSchema = Schema.TaggedStruct('followUp.pump', {
  reason: Schema.Literals(['git-initialized', 'bring-back-released']),
})

export const workspaceOutboxEffectSchema = Schema.Union([delegationWakeEffectSchema, followUpPumpEffectSchema])
export type WorkspaceOutboxEffect = Schema.Schema.Type<typeof workspaceOutboxEffectSchema>
export type WorkspaceOutboxKind = WorkspaceOutboxEffect['_tag']

/** Most entries one claim returns; a drain claims again until nothing is due. */
export const OUTBOX_CLAIM_LIMIT = 100

export const outboxEntryIdSchema = Schema.Number.check(
  Schema.isInt(),
  Schema.isGreaterThanOrEqualTo(1),
  Schema.isLessThanOrEqualTo(Number.MAX_SAFE_INTEGER),
)

/** Why an entry was retried or given up. Fixed codes only: handler errors never reach storage. */
export const outboxFailureCodeSchema = Schema.Literals(['handler-failed', 'no-handler', 'invalid-payload'])
export type OutboxFailureCode = Schema.Schema.Type<typeof outboxFailureCodeSchema>

export const workspaceOutboxEntrySchema = Schema.Struct({
  id: outboxEntryIdSchema,
  /** Claims so far, this one included. */
  attempts: Schema.Number.check(Schema.isInt(), Schema.isGreaterThanOrEqualTo(1)),
  effect: workspaceOutboxEffectSchema,
})
export type WorkspaceOutboxEntry = Schema.Schema.Type<typeof workspaceOutboxEntrySchema>

export const claimOutboxEffectsCommandSchema = Schema.Struct({
  ownerEpoch: workerEpochSchema,
  /** The claimer's clock in epoch milliseconds; entries with `availableAt <= now` are due. */
  now: millis,
  limit: Schema.Number.check(
    Schema.isInt(),
    Schema.isGreaterThanOrEqualTo(1),
    Schema.isLessThanOrEqualTo(OUTBOX_CLAIM_LIMIT),
  ),
})
export type ClaimOutboxEffectsCommand = Schema.Schema.Type<typeof claimOutboxEffectsCommandSchema>

export const workspaceOutboxClaimSchema = Schema.Struct({
  entries: Schema.Array(workspaceOutboxEntrySchema),
  /** Claimed rows this version could not read; the claim settled them `dead` (`invalid-payload`) instead. */
  abandoned: Schema.optional(
    Schema.Array(
      Schema.Struct({
        id: outboxEntryIdSchema,
        /** The stored `kind` column, which may name a tag this version does not know. */
        kind: Schema.String.check(Schema.isMaxLength(200)),
        attempts: Schema.Number.check(Schema.isInt(), Schema.isGreaterThanOrEqualTo(1)),
      }),
    ),
  ),
  /** The earliest `availableAt` still pending after this claim, or null when nothing is owed. */
  nextDueAt: Schema.NullOr(millis),
})
export type WorkspaceOutboxClaim = Schema.Schema.Type<typeof workspaceOutboxClaimSchema>

export const outboxOutcomeSchema = Schema.Union([
  Schema.TaggedStruct('done', {}),
  Schema.TaggedStruct('retry', { availableAt: millis, error: outboxFailureCodeSchema }),
  Schema.TaggedStruct('dead', { error: outboxFailureCodeSchema }),
])
export type OutboxOutcome = Schema.Schema.Type<typeof outboxOutcomeSchema>

export const settleOutboxEffectCommandSchema = Schema.Struct({
  id: outboxEntryIdSchema,
  ownerEpoch: workerEpochSchema,
  outcome: outboxOutcomeSchema,
})
export type SettleOutboxEffectCommand = Schema.Schema.Type<typeof settleOutboxEffectCommandSchema>

export const outboxDueAtSchema = Schema.NullOr(millis)
