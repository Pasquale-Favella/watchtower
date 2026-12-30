import { Rpc, RpcGroup } from 'effect/rpc'
import * as Schema from 'effect/Schema'

import * as Director from '../schemas/director.js'
import * as Learning from '../schemas/director-learning.js'
import { directorProposalIdSchema } from '../schemas/director-message.js'
import { projectIdSchema } from '../schemas/workspace.js'

const error = Director.DirectorError

export const DirectorRpcGroup = RpcGroup.make(
  Rpc.make('director:overview', {
    payload: Schema.Struct({}),
    success: Director.directorOverviewSchema,
    error,
  }),
  Rpc.make('director:activity', {
    payload: Schema.Struct({ projectId: projectIdSchema }),
    success: Schema.Array(Director.directorProposalViewSchema),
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
  Rpc.make('director:learning', {
    payload: Schema.Struct({}),
    success: Learning.directorLearningSchema,
    error,
  }),
  Rpc.make('director:learn', {
    payload: Schema.Struct({}),
    success: Learning.directorLearnResultSchema,
    error,
  }),
  Rpc.make('director:approveSuggestion', {
    payload: Schema.Struct({
      id: Learning.directorSuggestionIdSchema,
      lesson: Director.directorLessonDraftSchema,
      /** The lesson that takes the new rule, instead of a second one. */
      replaces: Schema.optional(Director.directorLessonIdSchema),
    }),
    success: Schema.Void,
    error,
  }),
  Rpc.make('director:rejectSuggestions', {
    payload: Schema.Struct({ ids: Schema.Array(Learning.directorSuggestionIdSchema) }),
    success: Schema.Void,
    error,
  }),
  Rpc.make('director:deleteLesson', {
    payload: Schema.Struct({ id: Director.directorLessonIdSchema }),
    success: Schema.Void,
    error,
  }),
)
