import { Rpc, RpcGroup } from 'effect/rpc'
import * as Schema from 'effect/Schema'

import {
  conversationForkContextSchema,
  conversationForkLinksSchema,
  conversationForkSchema,
  createConversationForkCommandSchema,
} from '../schemas/conversation-forks.js'
import { delegationListSchema, delegationRecordSchema } from '../schemas/delegation.js'
import { chatActivityQuerySchema, chatActivitySchema } from '../schemas/orb-chats.js'
import { promptConversationMatchesSchema, promptConversationSearchSchema } from '../schemas/prompt-context.js'
import { agentRunIdSchema, conversationIdSchema, projectIdSchema, taskIdSchema } from '../schemas/workspace.js'
import {
  claimOutboxEffectsCommandSchema,
  outboxDueAtSchema,
  settleOutboxEffectCommandSchema,
  workspaceOutboxClaimSchema,
} from '../schemas/workspace-outbox.js'
import {
  beginRunCommandSchema,
  checkoutRegistrationReceiptSchema,
  commandReceiptSchema,
  consumeSideChatBringBackCommandSchema,
  createDelegationCommandSchema,
  createTaskCommandSchema,
  delegationQuerySchema,
  delegationReceiptSchema,
  deleteSideChatTaskCommandSchema,
  dispatchClaimSchema,
  dispatchFailureCommandSchema,
  enqueueFollowUpCommandSchema,
  followUpReceiptSchema,
  nativeSessionBindingSchema,
  ownerEpochAcquisitionSchema,
  projectRegistrationReceiptSchema,
  promotedFollowUpSchema,
  queuedFollowUpHeadPageSchema,
  queuedFollowUpPageSchema,
  recordConversationHandoffCommandSchema,
  recordDriverEventCommandSchema,
  recordRequestResponseCommandSchema,
  recordSteerCommandSchema,
  registerCheckoutCommandSchema,
  registerProjectCommandSchema,
  renameTaskCommandSchema,
  reopenDelegationCommandSchema,
  requestResponsePageSchema,
  setDelegationPendingRequestCommandSchema,
  setDelegationWakeCommandSchema,
  setTaskArchivedCommandSchema,
  settleDelegationCommandSchema,
  settleDeliveryCommandSchema,
  sideChatBringBackOutcomeSchema,
  sideChatBringBackRecordSchema,
  steerIntentPageSchema,
  taskCreationReceiptSchema,
  taskMutationReceiptSchema,
  workerEpochSchema,
  WORKSPACE_STORE_COMMAND_BYTE_CAPACITY,
  workspaceCheckoutPageOptionsSchema,
  workspaceConversationPageRequestSchema,
  workspaceConversationPageSchema,
  workspaceEntityPageOptionsSchema,
  workspaceEventPageOptionsSchema,
  workspaceEventPageSchema,
  workspaceExecutionEventSchema,
  workspaceNativeAgentSessionPageSchema,
  workspacePayloadPageOptionsSchema,
  workspacePayloadPageSchema,
  workspacePendingRuntimeRequestPageOptionsSchema,
  workspacePendingRuntimeRequestPageSchema,
  workspaceProjectDetailSchema,
  workspaceProjectReadPageSchema,
  workspaceReadPageOptionsSchema,
  workspaceSnapshotSchema,
  WorkspaceStoreError,
  workspaceTaskDetailSchema,
  workspaceTaskPageOptionsSchema,
  workspaceTaskReadPageSchema,
} from '../schemas/workspace-store.js'
import { workspaceCoachWorkerRpcs } from './workspace.js'
import { workspaceDirectorWorkerRpcs } from './workspace-director.js'
import { workspaceScheduleWorkerRpcs } from './workspace-schedule.js'

export const WORKSPACE_WORKER_PROTOCOL_VERSION = 28
export const WORKSPACE_WORKER_REQUEST_CAPACITY = 64
export const WORKSPACE_WORKER_REQUEST_BYTE_CAPACITY = WORKSPACE_STORE_COMMAND_BYTE_CAPACITY
export const WORKSPACE_WORKER_RESPONSE_BYTE_CAPACITY = 4 * 1024 * 1024

const text = Schema.String.check(Schema.isTrimmed(), Schema.isMinLength(1))
const timestamp = beginRunCommandSchema.fields.issuedAt
const pageLimit = Schema.Number.check(Schema.isInt(), Schema.isGreaterThanOrEqualTo(1), Schema.isLessThanOrEqualTo(500))
export const workspaceWorkerDataSchema = Schema.Struct({ filename: text })
export type WorkspaceWorkerData = Schema.Schema.Type<typeof workspaceWorkerDataSchema>

export const workspaceWorkerReadySchema = Schema.Struct({
  protocolVersion: Schema.Literal(WORKSPACE_WORKER_PROTOCOL_VERSION),
})

export const nativeTurnAcknowledgementSchema = Schema.Struct({
  ownerEpoch: workerEpochSchema,
  nativeSessionId: text,
  nativeTurnId: Schema.optional(text),
  acknowledgedAt: timestamp,
})

const error = WorkspaceStoreError

export const WorkspaceWorkerRpcGroup = RpcGroup.make(
  ...workspaceCoachWorkerRpcs,
  ...workspaceDirectorWorkerRpcs,
  ...workspaceScheduleWorkerRpcs,
  Rpc.make('workspace-worker:ready', { success: workspaceWorkerReadySchema, error }),
  Rpc.make('workspace-worker:registerProject', {
    payload: registerProjectCommandSchema,
    success: projectRegistrationReceiptSchema,
    error,
  }),
  Rpc.make('workspace-worker:checkUnmanagedProjectPath', {
    payload: Schema.Struct({ path: Schema.String }),
    success: Schema.Void,
    error,
  }),
  Rpc.make('workspace-worker:reserveGitInitialization', {
    payload: Schema.Struct({ path: Schema.String, reservationId: Schema.String }),
    success: Schema.Void,
    error,
  }),
  Rpc.make('workspace-worker:releaseGitInitialization', {
    payload: Schema.Struct({ path: Schema.String, reservationId: Schema.String }),
    success: Schema.Void,
    error,
  }),
  Rpc.make('workspace-worker:registerCheckout', {
    payload: registerCheckoutCommandSchema,
    success: checkoutRegistrationReceiptSchema,
    error,
  }),
  Rpc.make('workspace-worker:createTask', {
    payload: createTaskCommandSchema,
    success: taskCreationReceiptSchema,
    error,
  }),
  Rpc.make('workspace-worker:renameTask', {
    payload: renameTaskCommandSchema,
    success: taskMutationReceiptSchema,
    error,
  }),
  Rpc.make('workspace-worker:setTaskArchived', {
    payload: setTaskArchivedCommandSchema,
    success: taskMutationReceiptSchema,
    error,
  }),
  Rpc.make('workspace-worker:beginRun', {
    payload: beginRunCommandSchema,
    success: commandReceiptSchema,
    error,
  }),
  Rpc.make('workspace-worker:claimDispatch', {
    payload: Schema.Struct({ runId: agentRunIdSchema, ownerEpoch: workerEpochSchema, claimedAt: timestamp }),
    success: dispatchClaimSchema,
    error,
  }),
  Rpc.make('workspace-worker:bindNativeSession', {
    payload: Schema.Struct({ runId: agentRunIdSchema, binding: nativeSessionBindingSchema }),
    success: Schema.Void,
    error,
  }),
  Rpc.make('workspace-worker:acknowledgeDispatch', {
    payload: Schema.Struct({ runId: agentRunIdSchema, acknowledgement: nativeTurnAcknowledgementSchema }),
    success: Schema.Void,
    error,
  }),
  Rpc.make('workspace-worker:recordDriverEvent', {
    payload: Schema.Struct({ runId: agentRunIdSchema, command: recordDriverEventCommandSchema }),
    success: workspaceExecutionEventSchema,
    error,
  }),
  Rpc.make('workspace-worker:recordConversationHandoff', {
    payload: Schema.Struct({ runId: agentRunIdSchema, command: recordConversationHandoffCommandSchema }),
    success: workspaceExecutionEventSchema,
    error,
  }),
  Rpc.make('workspace-worker:failDispatch', {
    payload: Schema.Struct({ runId: agentRunIdSchema, command: dispatchFailureCommandSchema }),
    success: Schema.Void,
    error,
  }),
  Rpc.make('workspace-worker:requestInterrupt', {
    payload: Schema.Struct({
      runId: agentRunIdSchema,
      ownerEpoch: workerEpochSchema,
      requestedAt: timestamp,
      shutdown: Schema.optional(Schema.Boolean),
    }),
    success: Schema.Void,
    error,
  }),
  Rpc.make('workspace-worker:recoverWorker', {
    payload: Schema.Struct({ replacedEpoch: workerEpochSchema, recoveredAt: timestamp }),
    success: Schema.Number.check(Schema.isInt(), Schema.isGreaterThanOrEqualTo(0)),
    error,
  }),
  Rpc.make('workspace-worker:releaseDispatchAfterCleanup', {
    payload: Schema.Struct({ runId: agentRunIdSchema, ownerEpoch: workerEpochSchema }),
    success: Schema.Void,
    error,
  }),
  Rpc.make('workspace-worker:releaseRetiredDispatches', {
    payload: Schema.Struct({ ownerEpoch: workerEpochSchema }),
    success: Schema.Void,
    error,
  }),
  Rpc.make('workspace-worker:recordSideChatBringBack', {
    payload: Schema.Struct({ record: sideChatBringBackRecordSchema }),
    success: sideChatBringBackOutcomeSchema,
    error,
  }),
  Rpc.make('workspace-worker:consumeSideChatBringBack', {
    payload: Schema.Struct({ runId: agentRunIdSchema, command: consumeSideChatBringBackCommandSchema }),
    success: Schema.NullOr(sideChatBringBackRecordSchema),
    error,
  }),
  Rpc.make('workspace-worker:readPendingSideChatBringBack', {
    payload: Schema.Struct({ conversationId: conversationIdSchema }),
    success: Schema.NullOr(sideChatBringBackRecordSchema),
    error,
  }),
  Rpc.make('workspace-worker:createConversationFork', {
    payload: createConversationForkCommandSchema,
    success: conversationForkSchema,
    error,
  }),
  Rpc.make('workspace-worker:readConversationForks', {
    payload: Schema.Struct({ conversationId: conversationIdSchema }),
    success: conversationForkLinksSchema,
    error,
  }),
  Rpc.make('workspace-worker:readConversationForkContext', {
    payload: Schema.Struct({ conversationId: conversationIdSchema }),
    success: Schema.NullOr(conversationForkContextSchema),
    error,
  }),
  Rpc.make('workspace-worker:deleteSideChatTask', {
    payload: deleteSideChatTaskCommandSchema,
    success: Schema.Boolean,
    error,
  }),
  Rpc.make('workspace-worker:acquireOwnerEpoch', {
    payload: Schema.Struct({ recoveredAt: timestamp }),
    success: ownerEpochAcquisitionSchema,
    error,
  }),
  Rpc.make('workspace-worker:pageEvents', {
    payload: workspaceEventPageOptionsSchema,
    success: workspaceEventPageSchema,
    error,
  }),
  Rpc.make('workspace-worker:readWorkspacePayload', {
    payload: workspacePayloadPageOptionsSchema,
    success: workspacePayloadPageSchema,
    error,
  }),
  Rpc.make('workspace-worker:readTaskSnapshot', {
    payload: Schema.Struct({ taskId: taskIdSchema, runLimit: pageLimit }),
    success: workspaceSnapshotSchema,
    error,
  }),
  Rpc.make('workspace-worker:listProjects', {
    payload: Schema.Struct({ options: Schema.optional(workspaceEntityPageOptionsSchema) }),
    success: workspaceProjectReadPageSchema,
    error,
  }),
  Rpc.make('workspace-worker:getProject', {
    payload: Schema.Struct({
      projectId: projectIdSchema,
      options: Schema.optional(workspaceCheckoutPageOptionsSchema),
    }),
    success: workspaceProjectDetailSchema,
    error,
  }),
  Rpc.make('workspace-worker:readConversationPage', {
    payload: workspaceConversationPageRequestSchema,
    success: workspaceConversationPageSchema,
    error,
  }),
  Rpc.make('workspace-worker:listTasks', {
    payload: Schema.Struct({ projectId: projectIdSchema, options: Schema.optional(workspaceTaskPageOptionsSchema) }),
    success: workspaceTaskReadPageSchema,
    error,
  }),
  Rpc.make('workspace-worker:searchPromptConversations', {
    payload: promptConversationSearchSchema,
    success: promptConversationMatchesSchema,
    error,
  }),
  Rpc.make('workspace-worker:listChatActivity', {
    payload: chatActivityQuerySchema,
    success: Schema.Array(chatActivitySchema),
    error,
  }),
  Rpc.make('workspace-worker:readTaskDetail', {
    payload: Schema.Struct({ taskId: taskIdSchema, options: Schema.optional(workspaceEntityPageOptionsSchema) }),
    success: workspaceTaskDetailSchema,
    error,
  }),
  Rpc.make('workspace-worker:listNativeAgentSessions', {
    payload: Schema.Struct({ taskId: taskIdSchema, options: Schema.optional(workspaceEntityPageOptionsSchema) }),
    success: workspaceNativeAgentSessionPageSchema,
    error,
  }),
  Rpc.make('workspace-worker:listPendingRuntimeRequests', {
    payload: Schema.Struct({ taskId: taskIdSchema, ...workspacePendingRuntimeRequestPageOptionsSchema.fields }),
    success: workspacePendingRuntimeRequestPageSchema,
    error,
  }),
  Rpc.make('workspace-worker:recordRequestResponse', {
    payload: recordRequestResponseCommandSchema,
    success: commandReceiptSchema,
    error,
  }),
  Rpc.make('workspace-worker:settleRequestResponse', {
    payload: Schema.Struct({ runId: agentRunIdSchema, requestId: text, outcome: settleDeliveryCommandSchema }),
    success: Schema.Void,
    error,
  }),
  Rpc.make('workspace-worker:recordSteer', {
    payload: recordSteerCommandSchema,
    success: commandReceiptSchema,
    error,
  }),
  Rpc.make('workspace-worker:settleSteer', {
    payload: Schema.Struct({ runId: agentRunIdSchema, commandId: text, outcome: settleDeliveryCommandSchema }),
    success: Schema.Void,
    error,
  }),
  Rpc.make('workspace-worker:enqueueFollowUp', {
    payload: enqueueFollowUpCommandSchema,
    success: followUpReceiptSchema,
    error,
  }),
  Rpc.make('workspace-worker:cancelQueuedFollowUp', {
    payload: Schema.Struct({ conversationId: conversationIdSchema, commandId: text }),
    success: Schema.Void,
    error,
  }),
  Rpc.make('workspace-worker:listQueuedFollowUps', {
    payload: Schema.Struct({
      conversationId: conversationIdSchema,
      options: Schema.optional(workspaceReadPageOptionsSchema),
    }),
    success: queuedFollowUpPageSchema,
    error,
  }),
  Rpc.make('workspace-worker:listQueuedFollowUpHeads', {
    payload: Schema.Struct({ options: Schema.optional(workspaceReadPageOptionsSchema) }),
    success: queuedFollowUpHeadPageSchema,
    error,
  }),
  Rpc.make('workspace-worker:holdQueuedFollowUps', {
    payload: Schema.Struct({ conversationId: conversationIdSchema, ownerEpoch: workerEpochSchema }),
    success: Schema.Void,
    error,
  }),
  Rpc.make('workspace-worker:listRequestResponses', {
    payload: Schema.Struct({ taskId: taskIdSchema, options: Schema.optional(workspaceReadPageOptionsSchema) }),
    success: requestResponsePageSchema,
    error,
  }),
  Rpc.make('workspace-worker:listSteerIntents', {
    payload: Schema.Struct({ taskId: taskIdSchema, options: Schema.optional(workspaceReadPageOptionsSchema) }),
    success: steerIntentPageSchema,
    error,
  }),
  Rpc.make('workspace-worker:promoteNextFollowUp', {
    payload: Schema.Struct({ conversationId: conversationIdSchema, command: beginRunCommandSchema }),
    success: Schema.NullOr(promotedFollowUpSchema),
    error,
  }),
  Rpc.make('workspace-worker:createDelegation', {
    payload: createDelegationCommandSchema,
    success: delegationReceiptSchema,
    error,
  }),
  Rpc.make('workspace-worker:getDelegation', {
    payload: Schema.Struct({ delegationId: text }),
    success: Schema.NullOr(delegationRecordSchema),
    error,
  }),
  Rpc.make('workspace-worker:getDelegationByChildTask', {
    payload: Schema.Struct({ childTaskId: taskIdSchema }),
    success: Schema.NullOr(delegationRecordSchema),
    error,
  }),
  Rpc.make('workspace-worker:listDelegations', {
    payload: delegationQuerySchema,
    success: delegationListSchema,
    error,
  }),
  Rpc.make('workspace-worker:settleDelegation', {
    payload: settleDelegationCommandSchema,
    success: delegationRecordSchema,
    error,
  }),
  Rpc.make('workspace-worker:setDelegationWake', {
    payload: setDelegationWakeCommandSchema,
    success: delegationRecordSchema,
    error,
  }),
  Rpc.make('workspace-worker:setDelegationPendingRequest', {
    payload: setDelegationPendingRequestCommandSchema,
    success: delegationRecordSchema,
    error,
  }),
  Rpc.make('workspace-worker:requestDelegationCancel', {
    payload: Schema.Struct({ delegationId: text, requestedAt: timestamp }),
    success: delegationRecordSchema,
    error,
  }),
  Rpc.make('workspace-worker:reopenDelegation', {
    payload: reopenDelegationCommandSchema,
    success: delegationRecordSchema,
    error,
  }),
  Rpc.make('workspace-worker:markDelegationRead', {
    payload: Schema.Struct({ delegationId: text, readAt: timestamp }),
    success: delegationRecordSchema,
    error,
  }),
  Rpc.make('workspace-worker:claimOutboxEffects', {
    payload: claimOutboxEffectsCommandSchema,
    success: workspaceOutboxClaimSchema,
    error,
  }),
  Rpc.make('workspace-worker:settleOutboxEffect', {
    payload: settleOutboxEffectCommandSchema,
    success: Schema.Void,
    error,
  }),
  Rpc.make('workspace-worker:readOutboxDueAt', { payload: Schema.Struct({}), success: outboxDueAtSchema, error }),
  Rpc.make('workspace-worker:countDeadOutboxEffects', {
    payload: Schema.Struct({}),
    success: Schema.Int.check(Schema.isGreaterThanOrEqualTo(0)),
    error,
  }),
  Rpc.make('workspace-worker:shutdown', { success: Schema.Void, error }),
)
