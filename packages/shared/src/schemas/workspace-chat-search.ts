import * as Schema from 'effect/Schema'

import { projectIdSchema, taskIdSchema } from './workspace.js'

export const WORKSPACE_CHAT_SEARCH_LIMIT = 12

/** Shown for a chat without a Project, and found by a search. */
export const NO_PROJECT_LABEL = 'No project'

/** An empty query lists the most recently active chats. */
export const workspaceChatSearchSchema = Schema.Struct({ query: Schema.String.check(Schema.isMaxLength(256)) })

export const workspaceChatMatchSchema = Schema.Struct({
  taskId: taskIdSchema,
  projectId: projectIdSchema,
  /** Null for a chat without a Project. */
  projectName: Schema.NullOr(Schema.String),
  title: Schema.String,
  activityAt: Schema.String,
})
export type WorkspaceChatMatch = Schema.Schema.Type<typeof workspaceChatMatchSchema>

export const workspaceChatMatchesSchema = Schema.Array(workspaceChatMatchSchema).check(
  Schema.isMaxLength(WORKSPACE_CHAT_SEARCH_LIMIT),
)
