import * as Schema from 'effect/Schema'

import { parseCron } from '../cron-expression.js'
import { agentRunStatusSchema } from './execution.js'
import { agentRunIdSchema } from './workspace.js'

export const SCHEDULE_INTERVAL_MIN_MINUTES = 1
export const SCHEDULE_INTERVAL_MAX_MINUTES = 7 * 24 * 60

const text = Schema.String.check(Schema.isTrimmed(), Schema.isMinLength(1), Schema.isMaxLength(200))
const timestamp = Schema.String.check(
  Schema.isPattern(/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d+)?(?:Z|[+-]\d{2}:\d{2})$/),
)
/** Epoch milliseconds. */
const instant = Schema.Number.check(
  Schema.isInt(),
  Schema.isGreaterThanOrEqualTo(0),
  Schema.isLessThanOrEqualTo(Number.MAX_SAFE_INTEGER),
)
const revision = Schema.Number.check(Schema.isInt(), Schema.isGreaterThanOrEqualTo(1))

export const scheduleIdSchema = text.pipe(Schema.brand('ScheduleId'))
export type ScheduleId = Schema.Schema.Type<typeof scheduleIdSchema>
export const scheduleRunIdSchema = text.pipe(Schema.brand('ScheduleRunId'))
export type ScheduleRunId = Schema.Schema.Type<typeof scheduleRunIdSchema>

export const intervalMinutesSchema = Schema.Number.check(
  Schema.isInt(),
  Schema.isGreaterThanOrEqualTo(SCHEDULE_INTERVAL_MIN_MINUTES),
  Schema.isLessThanOrEqualTo(SCHEDULE_INTERVAL_MAX_MINUTES),
)

/** A stored format: add tags and optional fields, never rename or tighten them. */
export const scheduleTimingSchema = Schema.Union([
  Schema.TaggedStruct('interval', { minutes: intervalMinutesSchema }),
  Schema.TaggedStruct('once', { at: instant }),
  /** Read in the computer's time zone. */
  Schema.TaggedStruct('cron', {
    expression: Schema.String.check(Schema.makeFilter(expression => parseCron(expression) !== null)),
  }),
])
export type ScheduleTiming = Schema.Schema.Type<typeof scheduleTimingSchema>

/** A stored format, like the timing. */
export const scheduleActionSchema = Schema.Union([
  Schema.TaggedStruct('director.check', {}),
  Schema.TaggedStruct('automation.run', { automationId: scheduleIdSchema }),
])
export type ScheduleAction = Schema.Schema.Type<typeof scheduleActionSchema>

export const scheduleRunStatusSchema = Schema.Literals(['queued', 'started', 'skipped', 'failed'])
export type ScheduleRunStatus = Schema.Schema.Type<typeof scheduleRunStatusSchema>

export const scheduleRunReasonSchema = Schema.Literals([
  /** The app was closed or the computer asleep at a fixed time. */
  'missed',
  /** The previous start had not been handled yet. */
  'overlap',
  /** The schedule was edited or paused before the start was handled. */
  'changed',
  'nothing-to-do',
  /** The agent it started before is still working or waits for the user. */
  'busy',
  /** The project or the agent it needs is gone. */
  'not-set-up',
  'unavailable',
])
export type ScheduleRunReason = Schema.Schema.Type<typeof scheduleRunReasonSchema>

export const scheduleRunSchema = Schema.Struct({
  id: scheduleRunIdSchema,
  scheduleId: scheduleIdSchema,
  dueAt: instant,
  status: scheduleRunStatusSchema,
  reason: Schema.NullOr(scheduleRunReasonSchema),
  agentRunId: Schema.NullOr(agentRunIdSchema),
  /** How the agent started by it stands now; absent when it started none. */
  agentRunStatus: Schema.optional(agentRunStatusSchema),
  createdAt: timestamp,
  settledAt: Schema.NullOr(timestamp),
})
export type ScheduleRun = Schema.Schema.Type<typeof scheduleRunSchema>

export const scheduleSchema = Schema.Struct({
  id: scheduleIdSchema,
  timing: scheduleTimingSchema,
  action: scheduleActionSchema,
  enabled: Schema.Boolean,
  /** Grows when the timing, the action or `enabled` changes, so a start prepared before is recognised. */
  revision,
  /** Null when paused or finished. */
  nextDueAt: Schema.NullOr(instant),
  lastRun: Schema.NullOr(scheduleRunSchema),
})
export type Schedule = Schema.Schema.Type<typeof scheduleSchema>

export const saveScheduleCommandSchema = Schema.Struct({
  id: scheduleIdSchema,
  timing: scheduleTimingSchema,
  action: scheduleActionSchema,
  enabled: Schema.Boolean,
  /** Ignored when nothing about the schedule changed, so an unrelated save never postpones it. */
  nextDueAt: Schema.NullOr(instant),
  savedAt: timestamp,
}).check(Schema.makeFilter(command => command.enabled || command.nextDueAt === null))
export type SaveScheduleCommand = Schema.Schema.Type<typeof saveScheduleCommandSchema>

export const claimScheduleCommandSchema = Schema.Struct({
  scheduleId: scheduleIdSchema,
  revision,
  dueAt: instant,
  runId: scheduleRunIdSchema,
  /** False records the start as missed. */
  start: Schema.Boolean,
  nextDueAt: Schema.NullOr(instant),
  claimedAt: timestamp,
})
export type ClaimScheduleCommand = Schema.Schema.Type<typeof claimScheduleCommandSchema>

export const rearmScheduleCommandSchema = Schema.Struct({
  scheduleId: scheduleIdSchema,
  revision,
  dueAt: instant,
  nextDueAt: instant,
})
export type RearmScheduleCommand = Schema.Schema.Type<typeof rearmScheduleCommandSchema>

export const settleScheduleRunCommandSchema = Schema.Struct({
  runId: scheduleRunIdSchema,
  status: Schema.Literals(['started', 'skipped', 'failed']),
  reason: Schema.NullOr(scheduleRunReasonSchema),
  agentRunId: Schema.NullOr(agentRunIdSchema),
  settledAt: timestamp,
})
export type SettleScheduleRunCommand = Schema.Schema.Type<typeof settleScheduleRunCommandSchema>

export const queuedScheduleRunSchema = Schema.Struct({
  id: scheduleRunIdSchema,
  action: scheduleActionSchema,
  timing: scheduleTimingSchema,
  claimedAt: timestamp,
  /** False once the schedule was edited or paused. */
  current: Schema.Boolean,
})
export type QueuedScheduleRun = Schema.Schema.Type<typeof queuedScheduleRunSchema>
