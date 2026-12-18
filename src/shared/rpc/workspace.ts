import { Rpc, RpcGroup } from 'effect/rpc'
import * as Schema from 'effect/Schema'

import * as Checkout from '@/shared/schemas/checkout.js'
import { damagedDatabaseSchema } from '@/shared/schemas/damaged-database.js'
import * as PromptContext from '@/shared/schemas/prompt-context.js'
import {
  agentRunIdSchema,
  conversationIdSchema,
  projectIdSchema,
  taskIdSchema,
  workspaceCheckoutIdSchema,
  workspaceCheckoutSchema,
} from '@/shared/schemas/workspace.js'
import * as Connections from '@/shared/schemas/workspace-connections.js'
import {
  browseWorkspaceDirectoriesSchema,
  CHOOSE_LOCAL_PROJECT_FOLDER,
  cloneWorkspaceProjectSchema,
  createWorkspaceProjectSchema,
  githubRepositorySchema,
  MANAGED_PROJECT_FOLDER,
  PROJECT_SETUP_MESSAGES,
  ProjectSetupError,
  registerWorkspaceProjectSchema,
  remoteRepositorySchema,
  remoteSourceReadinessSchema,
  workspaceDirectoryListingSchema,
  workspaceProjectRegistrationSchema,
} from '@/shared/schemas/workspace-projects.js'
import * as Store from '@/shared/schemas/workspace-store.js'

export const WORKSPACE_RPC_PROTOCOL_VERSION = 1
const beginRunFields = Store.beginRunCommandSchema.fields
const commandId = beginRunFields.commandId.check(Schema.isMaxLength(128))

const workspaceRpcErrorCodeSchema = Schema.Literals([
  'unavailable',
  'database-damaged',
  'not-found',
  'conflict',
  'stale',
  'invalid-request',
  'failed',
  'stream-overflow',
  'cleanup-unconfirmed',
  'unsupported-access-mode',
  'checkout-busy',
  'conversation-in-use',
  'git-initialization-conflict',
  'path-missing',
  'not-a-directory',
  'not-a-repository',
  'not-local-folder',
  'managed-folder',
  'scratch-inside-git',
])
export type WorkspaceRpcErrorCode = typeof workspaceRpcErrorCodeSchema.Type
/** `git-initialization-conflict` carries the store's own fixed message; every other code has exactly one. */
export type WorkspaceRpcFixedMessageCode = Exclude<WorkspaceRpcErrorCode, 'git-initialization-conflict'>

/** The fixed message for each failure code. Paths, causes and native error text never cross this boundary. */
export const workspaceRpcMessages = {
  unavailable: 'Workspace is unavailable.',
  'database-damaged': Store.WORKSPACE_DATABASE_DAMAGED,
  'not-found': 'Workspace record was not found.',
  conflict: 'Workspace command conflicts with existing state.',
  stale: 'Workspace command is stale.',
  'invalid-request': 'Workspace request is invalid.',
  failed: 'Workspace operation failed.',
  'stream-overflow': 'Workspace stream exceeded its limit. Resume from the last received sequence.',
  'cleanup-unconfirmed': 'Native connection cleanup could not be confirmed.',
  'unsupported-access-mode': 'The selected access mode is not available for this agent connection.',
  'checkout-busy':
    'Git refused the change. Commit or stash conflicting changes, or pick a branch no other worktree uses.',
  'conversation-in-use': 'This conversation already has an active agent turn. Wait for it to finish or stop it.',
  'path-missing': 'This folder does not exist.',
  'not-a-directory': 'This path is not a folder.',
  'not-a-repository': 'This folder is not a Git repository.',
  'not-local-folder': CHOOSE_LOCAL_PROJECT_FOLDER,
  'managed-folder': MANAGED_PROJECT_FOLDER,
  'scratch-inside-git':
    'Chats without a project are off because the Watchtower data folder is inside a Git repository.',
} as const satisfies Record<WorkspaceRpcFixedMessageCode, string>

export class WorkspaceRpcError extends Schema.TaggedError<WorkspaceRpcError>()('WorkspaceRpcError', {
  code: workspaceRpcErrorCodeSchema,
  message: Schema.Literals([...Object.values(workspaceRpcMessages), ...Store.gitInitializationConflictMessages]),
}) {
  /** The error for a code, with its fixed message. */
  static of(code: WorkspaceRpcFixedMessageCode): WorkspaceRpcError {
    return new WorkspaceRpcError({ code, message: workspaceRpcMessages[code] })
  }

  /** A Git initialization admission conflict, carrying which of the store's fixed messages applies. */
  static gitInitializationConflict(
    message: (typeof Store.gitInitializationConflictMessages)[number],
  ): WorkspaceRpcError {
    return new WorkspaceRpcError({ code: 'git-initialization-conflict', message })
  }
}

export const workspaceStatusSchema = Schema.Struct({
  protocolVersion: Schema.Literal(WORKSPACE_RPC_PROTOCOL_VERSION),
  state: Schema.Literals(['not-started', 'opening', 'ready', 'replacing', 'unavailable', 'stopped']),
  ownerEpoch: Schema.NullOr(Store.workerEpochSchema),
  highWatermark: Store.workspaceEventPageSchema.fields.highWatermark,
  /** Present while the store cannot open because its file is damaged: the file to move aside or restore. */
  damaged: Schema.optional(damagedDatabaseSchema),
  /** Outbox entries given up since the app started; each also has a `workspace.outbox.dead` Operational log record. */
  deadOutboxEntries: Schema.Number.check(Schema.isInt(), Schema.isGreaterThanOrEqualTo(0)),
})

/** Snapshot pages share one throughSequence; Events pages advance to later fixed watermarks.
 * Persist the last applied event sequence, then resubscribe after it on disconnect/overflow.
 * Payload summaries retain the store's payloadRef; resolve them before treating content as complete.
 */
export const workspaceEventFrameSchema = Schema.Struct({
  protocolVersion: Schema.Literal(WORKSPACE_RPC_PROTOCOL_VERSION),
  _tag: Schema.Literals(['Snapshot', 'Events']),
  throughSequence: Store.workspaceEventPageSchema.fields.highWatermark,
  page: Store.workspaceEventPageSchema,
})
export type WorkspaceEventFrame = Schema.Schema.Type<typeof workspaceEventFrameSchema>

export const workspaceStartRunRequestSchema = Schema.Struct({
  commandId,
  taskId: beginRunFields.taskId,
  conversationId: beginRunFields.conversationId,
  checkoutId: beginRunFields.checkoutId,
  generation: beginRunFields.generation,
  driverId: beginRunFields.driverId,
  connectionId: beginRunFields.connectionId,
  prompt: beginRunFields.prompt,
  attachments: beginRunFields.attachments,
  modelId: beginRunFields.modelId,
  modeId: beginRunFields.modeId,
  configValues: beginRunFields.configValues,
  accessMode: beginRunFields.accessMode,
  nativeSessionId: beginRunFields.nativeSessionId,
  retryOfRunId: beginRunFields.retryOfRunId,
})

const error = WorkspaceRpcError
/** Project setup reports its own fixed-message codes so the user learns which step failed. */
const setupError = Schema.Union([
  WorkspaceRpcError,
  ProjectSetupError.check(Schema.makeFilter(error => error.message === PROJECT_SETUP_MESSAGES[error.code])),
])
/** Command IDs bind durable client intent, not regenerated server timestamps/epochs/Run IDs.
 * Start/respond/steer/enqueue/promote return the original store receipt on replay.
 * Registration/task creation return durable receipts. Registration reuses an active repository's
 * original Project/main checkout without renaming or relocating it; reused is independent of replayed.
 * A different canonical main path for the same repository conflicts instead of silently relocating it.
 * Interrupt is a no-op while already pending; a failed native interrupt may be retried.
 * Cancellation reports removed for both cancelled and already removed/promoted entries; it never stops a promoted Run.
 */
export const WorkspaceRpcGroup = RpcGroup.make(
  Rpc.make('workspace:importAttachment', {
    payload: PromptContext.importPromptAttachmentSchema,
    success: PromptContext.promptAttachmentSchema,
    error,
  }),
  Rpc.make('workspace:previewAttachment', {
    payload: PromptContext.promptAttachmentSchema,
    success: Schema.NullOr(Schema.String),
    error,
  }),
  Rpc.make('workspace:searchPromptContext', {
    payload: PromptContext.searchPromptContextSchema,
    success: PromptContext.promptContextSearchResultSchema,
    error,
  }),
  Rpc.make('workspace:attachPromptContext', {
    payload: PromptContext.attachPromptContextSchema,
    success: PromptContext.promptAttachmentSchema,
    error,
  }),
  Rpc.make('workspace:resolvePromptReference', {
    payload: PromptContext.resolvePromptReferenceSchema,
    success: PromptContext.resolvedPromptReferenceSchema,
    error,
  }),
  Rpc.make('workspace:status', { success: workspaceStatusSchema, error }),
  Rpc.make('workspace:listConnections', {
    payload: Schema.Struct({}),
    success: Connections.workspaceConnectionListSchema,
    error,
  }),
  Rpc.make('workspace:ensureScratchProject', {
    payload: Schema.Struct({}),
    success: workspaceProjectRegistrationSchema,
    error,
  }),
  Rpc.make('workspace:ensureCoachProject', {
    payload: Schema.Struct({}),
    success: workspaceProjectRegistrationSchema,
    error,
  }),
  Rpc.make('workspace:getCoachChat', {
    payload: Schema.Struct({}),
    success: Schema.NullOr(Store.coachChatSchema),
    error,
  }),
  Rpc.make('workspace:discardCoachChat', {
    payload: Schema.Struct({ taskId: taskIdSchema }),
    success: Schema.Void,
    error,
  }),
  Rpc.make('workspace:chooseProjectDirectory', {
    payload: Schema.Struct({}),
    success: Schema.NullOr(Schema.String),
    error,
  }),
  Rpc.make('workspace:browseDirectories', {
    payload: browseWorkspaceDirectoriesSchema,
    success: workspaceDirectoryListingSchema,
    error,
  }),
  Rpc.make('workspace:remoteSourceReadiness', {
    payload: Schema.Struct({}),
    success: remoteSourceReadinessSchema,
    error,
  }),
  Rpc.make('workspace:lookupGitHubRepository', {
    payload: Schema.Struct({ repository: githubRepositorySchema }),
    success: remoteRepositorySchema,
    error: setupError,
  }),
  Rpc.make('workspace:createProject', {
    payload: Schema.Struct({
      commandId,
      path: createWorkspaceProjectSchema.fields.path,
      name: createWorkspaceProjectSchema.fields.name,
      publish: createWorkspaceProjectSchema.fields.publish,
    }),
    success: workspaceProjectRegistrationSchema,
    error: setupError,
  }),
  Rpc.make('workspace:cloneProject', {
    payload: Schema.Struct({
      commandId,
      path: cloneWorkspaceProjectSchema.fields.path,
      name: cloneWorkspaceProjectSchema.fields.name,
      source: cloneWorkspaceProjectSchema.fields.source,
    }),
    success: workspaceProjectRegistrationSchema,
    error: setupError,
  }),
  Rpc.make('workspace:inspectConnection', {
    payload: Schema.Struct({
      connectionId: Connections.workspaceConnectionSchema.fields.connectionId,
      /** Inspect again instead of reading the result shared since startup. */
      refresh: Schema.optional(Schema.Boolean),
    }),
    success: Connections.workspaceConnectionInspectionSchema,
    error,
  }),
  Rpc.make('workspace:registerProject', {
    payload: Schema.Struct({
      commandId,
      path: registerWorkspaceProjectSchema.fields.path,
      name: registerWorkspaceProjectSchema.fields.name,
      createIfMissing: registerWorkspaceProjectSchema.fields.createIfMissing,
    }),
    success: workspaceProjectRegistrationSchema,
    error,
  }),
  Rpc.make('workspace:initializeProjectGit', {
    payload: Store.initializeProjectGitRequestSchema.mapFields(fields => ({ ...fields, commandId })),
    success: workspaceProjectRegistrationSchema,
    error: setupError,
  }),
  Rpc.make('workspace:createTask', {
    payload: Schema.Struct({
      commandId,
      projectId: projectIdSchema,
      title: Store.createTaskCommandSchema.fields.task.fields.title,
      description: Store.createTaskCommandSchema.fields.task.fields.description,
    }),
    success: Schema.Struct({
      commandId,
      taskId: taskIdSchema,
      conversationId: conversationIdSchema,
      replayed: Schema.Boolean,
    }),
    error,
  }),
  Rpc.make('workspace:renameTask', {
    payload: Schema.Struct({
      commandId,
      taskId: taskIdSchema,
      title: Store.renameTaskCommandSchema.fields.title,
    }),
    success: Store.taskMutationReceiptSchema,
    error,
  }),
  Rpc.make('workspace:setTaskArchived', {
    payload: Schema.Struct({ commandId, taskId: taskIdSchema, archived: Schema.Boolean }),
    success: Store.taskMutationReceiptSchema,
    error,
  }),
  Rpc.make('workspace:listBranches', {
    payload: Schema.Struct({ projectId: projectIdSchema, checkoutId: Schema.optional(workspaceCheckoutIdSchema) }),
    success: Checkout.checkoutBranchesSchema,
    error,
  }),
  /** Runs `git switch` in the checkout. Git refuses when uncommitted changes conflict or the branch is in use. */
  Rpc.make('workspace:switchBranch', {
    payload: Schema.Struct({
      commandId,
      projectId: projectIdSchema,
      checkoutId: workspaceCheckoutIdSchema,
      branch: Checkout.switchBranchRequestSchema.fields.branch,
    }),
    success: Checkout.checkoutBranchesSchema,
    error,
  }),
  /** Creates an isolated worktree on a new branch from the base branch and registers it as a checkout. Replays. */
  Rpc.make('workspace:createWorktree', {
    payload: Schema.Struct({
      commandId,
      projectId: projectIdSchema,
      baseBranch: Checkout.switchBranchRequestSchema.fields.branch,
    }),
    success: workspaceCheckoutSchema,
    error,
  }),
  Rpc.make('workspace:listProjects', {
    payload: Schema.Struct({ options: Schema.optional(Store.workspaceEntityPageOptionsSchema) }),
    success: Store.workspaceProjectReadPageSchema,
    error,
  }),
  Rpc.make('workspace:getProject', {
    payload: Schema.Struct({
      projectId: projectIdSchema,
      options: Schema.optional(Store.workspaceCheckoutPageOptionsSchema),
    }),
    success: Store.workspaceProjectDetailSchema,
    error,
  }),
  Rpc.make('workspace:listTasks', {
    payload: Schema.Struct({
      projectId: projectIdSchema,
      options: Schema.optional(Store.workspaceTaskPageOptionsSchema),
    }),
    success: Store.workspaceTaskReadPageSchema,
    error,
  }),
  Rpc.make('workspace:readTaskDetail', {
    payload: Schema.Struct({ taskId: taskIdSchema, options: Schema.optional(Store.workspaceEntityPageOptionsSchema) }),
    success: Store.workspaceTaskDetailSchema,
    error,
  }),
  Rpc.make('workspace:readTaskSnapshot', {
    payload: Schema.Struct({
      taskId: taskIdSchema,
      runLimit: Schema.Number.check(Schema.isInt(), Schema.isGreaterThanOrEqualTo(1), Schema.isLessThanOrEqualTo(500)),
    }),
    success: Store.workspaceSnapshotSchema,
    error,
  }),
  Rpc.make('workspace:listNativeAgentSessions', {
    payload: Schema.Struct({ taskId: taskIdSchema, options: Schema.optional(Store.workspaceEntityPageOptionsSchema) }),
    success: Store.workspaceNativeAgentSessionPageSchema,
    error,
  }),
  Rpc.make('workspace:readConversationPage', {
    payload: Store.workspaceConversationPageRequestSchema,
    success: Store.workspaceConversationPageSchema,
    error,
  }),
  Rpc.make('workspace:listPendingRuntimeRequests', {
    payload: Schema.Struct({ taskId: taskIdSchema, ...Store.workspacePendingRuntimeRequestPageOptionsSchema.fields }),
    success: Store.workspacePendingRuntimeRequestPageSchema,
    error,
  }),
  Rpc.make('workspace:readWorkspacePayload', {
    payload: Store.workspacePayloadPageOptionsSchema,
    success: Store.workspacePayloadPageSchema,
    error,
  }),
  Rpc.make('workspace:listQueuedFollowUps', {
    payload: Schema.Struct({
      conversationId: conversationIdSchema,
      options: Schema.optional(Store.workspaceReadPageOptionsSchema),
    }),
    success: Store.queuedFollowUpPageSchema,
    error,
  }),
  Rpc.make('workspace:listRequestResponses', {
    payload: Schema.Struct({ taskId: taskIdSchema, options: Schema.optional(Store.workspaceReadPageOptionsSchema) }),
    success: Store.requestResponsePageSchema,
    error,
  }),
  Rpc.make('workspace:listSteerIntents', {
    payload: Schema.Struct({ taskId: taskIdSchema, options: Schema.optional(Store.workspaceReadPageOptionsSchema) }),
    success: Store.steerIntentPageSchema,
    error,
  }),
  Rpc.make('workspace:startRun', {
    payload: workspaceStartRunRequestSchema,
    success: Store.commandReceiptSchema,
    error,
  }),
  Rpc.make('workspace:interrupt', {
    payload: Schema.Struct({ commandId, runId: agentRunIdSchema }),
    success: Schema.Struct({ commandId, runId: agentRunIdSchema, outcome: Schema.Literal('interruptRequested') }),
    error,
  }),
  Rpc.make('workspace:respond', {
    payload: Schema.Struct({
      commandId,
      runId: agentRunIdSchema,
      generation: Store.recordRequestResponseCommandSchema.fields.generation,
      requestId: Store.recordRequestResponseCommandSchema.fields.requestId,
      decision: Store.recordRequestResponseCommandSchema.fields.decision,
    }),
    success: Store.commandReceiptSchema,
    error,
  }),
  Rpc.make('workspace:steer', {
    payload: Schema.Struct({
      commandId,
      runId: agentRunIdSchema,
      generation: Store.recordSteerCommandSchema.fields.generation,
      expectedNativeTurnId: Store.recordSteerCommandSchema.fields.expectedNativeTurnId,
      message: Store.recordSteerCommandSchema.fields.message,
      attachments: Store.recordSteerCommandSchema.fields.attachments,
    }),
    success: Store.commandReceiptSchema,
    error,
  }),
  Rpc.make('workspace:enqueueFollowUp', {
    payload: Schema.Struct({
      commandId,
      taskId: taskIdSchema,
      conversationId: conversationIdSchema,
      checkoutId: Store.enqueueFollowUpCommandSchema.fields.checkoutId,
      generation: Store.enqueueFollowUpCommandSchema.fields.generation,
      nativeSessionId: Store.enqueueFollowUpCommandSchema.fields.nativeSessionId,
      prompt: Store.enqueueFollowUpCommandSchema.fields.prompt,
      attachments: Store.enqueueFollowUpCommandSchema.fields.attachments,
      driverId: Store.enqueueFollowUpCommandSchema.fields.driverId,
      connectionId: Store.enqueueFollowUpCommandSchema.fields.connectionId,
      modelId: Store.enqueueFollowUpCommandSchema.fields.modelId,
      modeId: Store.enqueueFollowUpCommandSchema.fields.modeId,
      configValues: Store.enqueueFollowUpCommandSchema.fields.configValues,
      accessMode: Store.enqueueFollowUpCommandSchema.fields.accessMode,
    }),
    success: Store.followUpReceiptSchema,
    error,
  }),
  Rpc.make('workspace:cancelQueuedFollowUp', {
    payload: Schema.Struct({ commandId, conversationId: conversationIdSchema, targetCommandId: commandId }),
    success: Schema.Struct({
      commandId,
      targetCommandId: commandId,
      outcome: Schema.Literal('removed'),
    }),
    error,
  }),
  Rpc.make('workspace:promoteQueuedFollowUp', {
    payload: workspaceStartRunRequestSchema,
    success: Schema.NullOr(Store.promotedFollowUpSchema),
    error,
  }),
  Rpc.make('workspace:events', {
    payload: Schema.Struct({ afterSequence: Store.workspaceEventPageOptionsSchema.fields.afterSequence }),
    success: workspaceEventFrameSchema,
    error,
    stream: true,
  }),
)

/** Coach operations routed to the Workspace writer. */
export const workspaceCoachWorkerRpcs = [
  Rpc.make('workspace-worker:listActiveCoachRuns', {
    payload: Schema.Struct({ taskId: taskIdSchema }),
    success: Schema.Array(agentRunIdSchema),
    error: Store.WorkspaceStoreError,
  }),
  Rpc.make('workspace-worker:getCoachChat', {
    payload: Schema.Struct({}),
    success: Schema.NullOr(Store.coachChatSchema),
    error: Store.WorkspaceStoreError,
  }),
  Rpc.make('workspace-worker:purgeCoachChat', {
    payload: Schema.Struct({ taskId: taskIdSchema }),
    success: Schema.Void,
    error: Store.WorkspaceStoreError,
  }),
  Rpc.make('workspace-worker:sweepCoachChats', {
    payload: Schema.Struct({}),
    success: Schema.Void,
    error: Store.WorkspaceStoreError,
  }),
] as const
