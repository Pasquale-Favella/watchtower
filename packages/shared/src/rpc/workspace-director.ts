import { Rpc } from 'effect/rpc'
import * as Schema from 'effect/Schema'

import * as Director from '../schemas/director.js'
import * as Learning from '../schemas/director-learning.js'
import { agentRunIdSchema } from '../schemas/workspace.js'
import * as Store from '../schemas/workspace-store.js'

const error = Store.WorkspaceStoreError

export const workspaceDirectorWorkerRpcs = [
  Rpc.make('workspace-worker:getDirectorChat', {
    payload: Schema.Struct({}),
    success: Schema.NullOr(Store.coachChatSchema),
    error,
  }),
  Rpc.make('workspace-worker:readDirectorSettings', {
    payload: Schema.Struct({}),
    success: Director.directorSettingsSchema,
    error,
  }),
  Rpc.make('workspace-worker:saveDirectorSettings', {
    payload: Director.saveDirectorSettingsCommandSchema,
    success: Schema.Void,
    error,
  }),
  Rpc.make('workspace-worker:listDirectorLessons', {
    payload: Schema.Struct({}),
    success: Schema.Array(Director.directorLessonViewSchema),
    error,
  }),
  Rpc.make('workspace-worker:saveDirectorLesson', {
    payload: Director.directorLessonSchema,
    success: Schema.Void,
    error,
  }),
  Rpc.make('workspace-worker:deleteDirectorLesson', {
    payload: Schema.Struct({ lessonId: Director.directorLessonIdSchema }),
    success: Schema.Void,
    error,
  }),
  Rpc.make('workspace-worker:listDirectorChats', {
    payload: Director.directorChatQuerySchema,
    success: Schema.Array(Director.directorChatFactsSchema),
    error,
  }),
  Rpc.make('workspace-worker:recordDirectorCheck', {
    payload: Schema.Struct({ directorRunId: agentRunIdSchema, runIds: Schema.Array(agentRunIdSchema) }),
    success: Schema.Void,
    error,
  }),
  Rpc.make('workspace-worker:listDirectorProposals', {
    payload: Director.directorProposalQuerySchema,
    success: Schema.Array(Director.directorProposalViewSchema),
    error,
  }),
  Rpc.make('workspace-worker:createDirectorProposal', {
    payload: Director.createDirectorProposalCommandSchema,
    success: Director.directorProposalViewSchema,
    error,
  }),
  Rpc.make('workspace-worker:approveDirectorProposal', {
    payload: Director.approveDirectorProposalCommandSchema,
    success: Director.directorProposalViewSchema,
    error,
  }),
  Rpc.make('workspace-worker:dismissDirectorProposal', {
    payload: Director.dismissDirectorProposalCommandSchema,
    success: Director.directorProposalViewSchema,
    error,
  }),
  Rpc.make('workspace-worker:listDirectorUserMessages', {
    payload: Learning.directorUserMessageQuerySchema,
    success: Schema.Array(Learning.directorUserMessageSchema),
    error,
  }),
  Rpc.make('workspace-worker:getDirectorReading', {
    payload: Schema.Struct({ runId: agentRunIdSchema }),
    success: Schema.NullOr(Learning.directorReadingSchema),
    error,
  }),
  Rpc.make('workspace-worker:startDirectorReading', {
    payload: Learning.directorReadingSchema,
    success: Schema.Void,
    error,
  }),
  Rpc.make('workspace-worker:readDirectorLearning', {
    payload: Schema.Struct({}),
    success: Learning.directorLearningRecordSchema,
    error,
  }),
  Rpc.make('workspace-worker:finishDirectorReading', {
    payload: Learning.finishDirectorReadingCommandSchema,
    success: Schema.Void,
    error,
  }),
  Rpc.make('workspace-worker:answerDirectorSuggestions', {
    payload: Learning.answerDirectorSuggestionsCommandSchema,
    success: Schema.Void,
    error,
  }),
] as const
