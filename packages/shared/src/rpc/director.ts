import { Rpc, RpcGroup } from 'effect/rpc'
import * as Schema from 'effect/Schema'

import * as Director from '../schemas/director.js'
import { directorProposalIdSchema } from '../schemas/director-message.js'

const error = Director.DirectorError

export const DirectorRpcGroup = RpcGroup.make(
  Rpc.make('director:overview', {
    payload: Schema.Struct({}),
    success: Director.directorOverviewSchema,
    error,
  }),
  /** Safe to repeat without `fresh`: it returns the chat that is open. */
  Rpc.make('director:openChat', {
    payload: Schema.Struct({ fresh: Schema.Boolean }),
    success: Director.directorChatSchema,
    error,
  }),
  Rpc.make('director:saveSettings', {
    payload: Director.directorSettingsSchema,
    success: Schema.Void,
    error,
  }),
  Rpc.make('director:checkNow', {
    payload: Schema.Struct({}),
    success: Director.directorCheckResultSchema,
    error,
  }),
  Rpc.make('director:approve', {
    payload: Schema.Struct({
      proposalId: directorProposalIdSchema,
      message: Director.approveDirectorProposalCommandSchema.fields.message,
      lesson: Schema.optional(Director.directorLessonDraftSchema),
    }),
    success: Director.directorProposalViewSchema,
    error,
  }),
  Rpc.make('director:dismiss', {
    payload: Schema.Struct({
      proposalId: directorProposalIdSchema,
      lesson: Schema.optional(Director.directorLessonDraftSchema),
    }),
    success: Director.directorProposalViewSchema,
    error,
  }),
  Rpc.make('director:saveLesson', {
    payload: Schema.Struct({
      id: Schema.optional(Director.directorLessonIdSchema),
      ...Director.directorLessonDraftSchema.fields,
      paused: Schema.optional(Schema.Boolean),
    }),
    success: Director.directorLessonSchema,
    error,
  }),
  Rpc.make('director:deleteLesson', {
    payload: Schema.Struct({ id: Director.directorLessonIdSchema }),
    success: Schema.Void,
    error,
  }),
)
