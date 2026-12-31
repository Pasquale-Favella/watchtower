import * as Schema from 'effect/Schema'

import { agentRunStatusSchema } from './execution.js'
import { projectIdSchema, taskIdSchema } from './workspace.js'

export const MAX_MACHINES = 32

/** A name from the user's SSH settings, or user@address. Never an SSH option. */
export const machineHostSchema = Schema.String.check(
  Schema.isPattern(/^[A-Za-z0-9_][A-Za-z0-9_.@:%-]*$/),
  Schema.isMaxLength(255),
)

/** A chat as a list shows it, without opening it. */
export const chatSummarySchema = Schema.Struct({
  id: taskIdSchema,
  title: Schema.String,
  projectId: projectIdSchema,
  project: Schema.String,
  status: Schema.Union([agentRunStatusSchema, Schema.Literal('idle')]),
  /** How the last run stands or ended. `status` says `idle` once it ended. */
  lastRunStatus: Schema.NullOr(agentRunStatusSchema),
  needsYou: Schema.Boolean,
  /** Tells one wait from the next. */
  pendingRequestId: Schema.NullOr(Schema.String),
  connectionId: Schema.NullOr(Schema.String),
  lastActivityAt: Schema.String,
})
export type ChatSummary = Schema.Schema.Type<typeof chatSummarySchema>

export const machineProblemSchema = Schema.Literals([
  /** SSH failed: the address, the key, an unknown host key or the network. */
  'unreachable',
  /** The `watchtower` command is not where its service installs it. */
  'not-installed',
  'not-running',
  /** The two sides do not share the same contracts. */
  'different-version',
  'lost',
])
export type MachineProblem = Schema.Schema.Type<typeof machineProblemSchema>

export const machineStateSchema = Schema.Union([
  Schema.TaggedStruct('Connecting', {}),
  Schema.TaggedStruct('Connected', { chats: Schema.Array(chatSummarySchema) }),
  Schema.TaggedStruct('Unavailable', { problem: machineProblemSchema }),
])
export type MachineState = Schema.Schema.Type<typeof machineStateSchema>

export const machineSchema = Schema.Struct({ host: machineHostSchema, state: machineStateSchema })
export type Machine = Schema.Schema.Type<typeof machineSchema>

/** The first line `watchtower bridge` prints; RPC frames follow, one per line. */
export const bridgeGreetingSchema = Schema.TaggedStruct('WatchtowerBridge', { appVersion: Schema.String })
