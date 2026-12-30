import * as Schema from 'effect/Schema'

import { agentAccessModeSchema, agentChoiceSchema, agentRunStatusSchema } from './execution.js'
import {
  saveScheduleCommandSchema,
  scheduleIdSchema,
  scheduleRunIdSchema,
  scheduleRunSchema,
  scheduleSchema,
  scheduleTimingSchema,
} from './schedule.js'
import { agentRunIdSchema, conversationIdSchema, projectIdSchema, taskIdSchema } from './workspace.js'

/** Marks the agent runs that an automation started. */
export const AUTOMATION_RUN_PREFIX = 'automation-run-'
export const AUTOMATIONS_MAX = 100
export const AUTOMATION_NAME_MAX_CHARS = 80
export const AUTOMATION_PROMPT_MAX_CHARS = 8_000

const bounded = (max: number) => Schema.String.check(Schema.isTrimmed(), Schema.isMinLength(1), Schema.isMaxLength(max))
const { savedAt: timestamp } = saveScheduleCommandSchema.fields

/** `sameChatFresh` writes in one chat, where the agent starts each time without the earlier messages. */
export const automationDestinationSchema = Schema.Literals(['newChat', 'sameChat', 'sameChatFresh'])
export type AutomationDestination = Schema.Schema.Type<typeof automationDestinationSchema>

const content = {
  name: bounded(AUTOMATION_NAME_MAX_CHARS),
  prompt: bounded(AUTOMATION_PROMPT_MAX_CHARS),
  projectId: projectIdSchema,
  agent: agentChoiceSchema,
  accessMode: agentAccessModeSchema,
  destination: automationDestinationSchema,
}

export const automationDraftSchema = Schema.Struct({ ...content, timing: scheduleTimingSchema })
export type AutomationDraft = Schema.Schema.Type<typeof automationDraftSchema>

/** A stored format: add optional fields, never rename or tighten them. When it starts is in its schedule. */
export const automationSchema = Schema.Struct({
  ...content,
  /** Also the id of its schedule. */
  id: scheduleIdSchema,
  /** The turn in which Director last wrote it for the user. */
  directorRunId: Schema.optional(agentRunIdSchema),
  createdAt: timestamp,
  updatedAt: timestamp,
})
export type Automation = Schema.Schema.Type<typeof automationSchema>

export const automationChatSchema = Schema.Struct({
  taskId: taskIdSchema,
  conversationId: conversationIdSchema,
  projectId: projectIdSchema,
  title: Schema.String,
})
export type AutomationChat = Schema.Schema.Type<typeof automationChatSchema>

export const automationViewSchema = Schema.Struct({
  ...automationSchema.fields,
  timing: scheduleTimingSchema,
  enabled: Schema.Boolean,
  nextDueAt: scheduleSchema.fields.nextDueAt,
  lastRun: Schema.NullOr(scheduleRunSchema),
  /** The chat of the latest agent it started, unless that chat was archived. */
  lastChat: Schema.NullOr(Schema.Struct({ ...automationChatSchema.fields, runStatus: agentRunStatusSchema })),
})
export type AutomationView = Schema.Schema.Type<typeof automationViewSchema>

export const automationRunSchema = Schema.Struct({
  ...scheduleRunSchema.fields,
  chat: Schema.NullOr(automationChatSchema),
})
export type AutomationRun = Schema.Schema.Type<typeof automationRunSchema>

export const saveAutomationCommandSchema = Schema.Struct({
  automation: automationSchema,
  timing: scheduleTimingSchema,
  enabled: Schema.Boolean,
  nextDueAt: scheduleSchema.fields.nextDueAt,
}).check(Schema.makeFilter(command => command.enabled || command.nextDueAt === null))
export type SaveAutomationCommand = Schema.Schema.Type<typeof saveAutomationCommandSchema>

export const startAutomationCommandSchema = Schema.Struct({
  automationId: scheduleIdSchema,
  runId: scheduleRunIdSchema,
  startedAt: timestamp,
})
export type StartAutomationCommand = Schema.Schema.Type<typeof startAutomationCommandSchema>

export const automationErrorCodeSchema = Schema.Literals([
  'not-found',
  'invalid-request',
  'time-passed',
  'limit',
  'already-starting',
  'unavailable',
])
export class AutomationError extends Schema.TaggedError<AutomationError>()('AutomationError', {
  code: automationErrorCodeSchema,
  message: Schema.String,
}) {}
export const automationUnavailable = () =>
  new AutomationError({ code: 'unavailable', message: 'Automations are unavailable right now.' })
