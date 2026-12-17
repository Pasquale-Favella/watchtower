import * as NodeFileSystem from '@effect/platform-node/NodeFileSystem'
import * as NodePath from '@effect/platform-node/NodePath'
import * as Sqlite from '@effect/sql-sqlite-node'
import * as Effect from 'effect/Effect'
import * as FileSystem from 'effect/FileSystem'
import * as Layer from 'effect/Layer'
import * as Path from 'effect/Path'
import * as SqlClient from 'effect/sql/SqlClient'

import { WorkspaceStore } from '@/core/ports/workspace-store.js'
import { configureOwnedStoreConnection, recogniseDamagedDatabase } from '@/infrastructure/sqlite/owned-store.js'
import { runSqliteMigrations, UnsupportedLedgerSchemaVersion } from '@/infrastructure/sqlite/sqlite-migrations.js'
import { makeCoachChats } from '@/infrastructure/sqlite/workspace/coach-chats.js'
import { makeConversationForks } from '@/infrastructure/sqlite/workspace/conversation-forks.js'
import { makeConversationReads } from '@/infrastructure/sqlite/workspace/conversation-reads.js'
import { makeDelegations } from '@/infrastructure/sqlite/workspace/delegations.js'
import { makeDispatch } from '@/infrastructure/sqlite/workspace/dispatch.js'
import { makeDispatchOwnership } from '@/infrastructure/sqlite/workspace/dispatch-ownership.js'
import { makeFollowUpRows } from '@/infrastructure/sqlite/workspace/follow-up-rows.js'
import { makeFollowUps } from '@/infrastructure/sqlite/workspace/follow-ups.js'
import { workspaceMigrations } from '@/infrastructure/sqlite/workspace/migrations/registry.js'
import { makeOutbox } from '@/infrastructure/sqlite/workspace/outbox.js'
import { makeProjectReads } from '@/infrastructure/sqlite/workspace/project-reads.js'
import { makeProjects } from '@/infrastructure/sqlite/workspace/projects.js'
import { makePromptConversationSearch } from '@/infrastructure/sqlite/workspace/prompt-conversation-search.js'
import { makeReceipts } from '@/infrastructure/sqlite/workspace/receipts.js'
import { makeRuntimeIntents } from '@/infrastructure/sqlite/workspace/runtime-intents.js'
import { makeSideChats } from '@/infrastructure/sqlite/workspace/side-chats.js'
import { makeGuard, safeError, type WorkspaceStoreContext } from '@/infrastructure/sqlite/workspace/store-support.js'
import { makeTasks } from '@/infrastructure/sqlite/workspace/tasks.js'
import { makeWorkerRecovery } from '@/infrastructure/sqlite/workspace/worker-recovery.js'

// Each aggregate builds its operations from the shared context; later modules take what they need from earlier ones.
const makeService = Effect.gen(function* () {
  const fs = yield* FileSystem.FileSystem
  const path = yield* Path.Path
  const sql = yield* SqlClient.SqlClient
  yield* sql.unsafe('PRAGMA foreign_keys = ON')
  yield* sql.unsafe('PRAGMA journal_mode = WAL')
  yield* sql.unsafe('PRAGMA synchronous = FULL')
  yield* configureOwnedStoreConnection
  yield* runSqliteMigrations(workspaceMigrations).pipe(
    Effect.mapError(error =>
      error instanceof UnsupportedLedgerSchemaVersion
        ? safeError('invalid-data', 'Workspace database schema is newer than this application supports')
        : error,
    ),
  )
  // Reservations share the dispatch admission connection and live only as long as its worker.
  yield* sql`CREATE TEMP TABLE workspace_git_initialization (path TEXT PRIMARY KEY, reservation_id TEXT NOT NULL)`
  const ctx: WorkspaceStoreContext = { sql, fs, path, guard: makeGuard(sql) }
  const { guard } = ctx
  const receipts = makeReceipts(ctx)
  const outbox = makeOutbox(ctx)
  const delegations = makeDelegations(ctx, { ...receipts, ...outbox })
  const followUpRows = makeFollowUpRows(ctx)
  const projectReads = makeProjectReads(ctx, followUpRows)
  const conversationReads = makeConversationReads(ctx)
  const projects = makeProjects(ctx, { ...receipts, ...projectReads, ...outbox })
  const tasks = makeTasks(ctx, receipts)
  const conversationForks = makeConversationForks(ctx, receipts)
  const coachChats = makeCoachChats(ctx)
  const dispatchOwnership = makeDispatchOwnership(ctx)
  const sideChats = makeSideChats(ctx, { ...dispatchOwnership, ...outbox })
  const dispatch = makeDispatch(ctx, { ...receipts, ...projects, ...delegations, ...dispatchOwnership, ...sideChats })
  const workerRecovery = makeWorkerRecovery(ctx, { ...delegations, ...sideChats, ...outbox })
  const runtimeIntents = makeRuntimeIntents(ctx, { ...receipts, ...dispatchOwnership })
  const followUps = makeFollowUps(ctx, { ...receipts, ...followUpRows, ...dispatch, ...delegations })
  const promptConversationSearch = makePromptConversationSearch(ctx)

  return WorkspaceStore.of({
    searchPromptConversations: request => guard(promptConversationSearch.searchPromptConversations(request)),
    registerProject: command =>
      '_tag' in command ? projects.convertDirectoryProject(command) : projects.registerNewOrExistingProject(command),
    checkUnmanagedProjectPath: path => guard(projects.checkProjectPathMembership(path)),
    reserveGitInitialization: projects.reserveGitInitialization,
    releaseGitInitialization: projects.releaseGitInitialization,
    registerCheckout: projects.registerCheckout,
    createTask: tasks.createTask,
    listActiveCoachRuns: coachChats.listActiveCoachRuns,
    getCoachChat: coachChats.getCoachChat,
    purgeCoachChat: coachChats.purgeCoachChat,
    sweepCoachChats: coachChats.sweepCoachChats,
    renameTask: tasks.renameTask,
    setTaskArchived: tasks.setTaskArchived,
    beginRun: dispatch.beginRun,
    claimDispatch: dispatch.claimDispatch,
    bindNativeSession: dispatch.bindNativeSession,
    acknowledgeDispatch: dispatch.acknowledgeDispatch,
    recordDriverEvent: dispatch.recordDriverEvent,
    recordConversationHandoff: dispatch.recordConversationHandoff,
    failDispatch: dispatch.failDispatch,
    requestInterrupt: dispatch.requestInterrupt,
    recordRequestResponse: runtimeIntents.recordRequestResponse,
    settleRequestResponse: runtimeIntents.settleRequestResponse,
    recordSteer: runtimeIntents.recordSteer,
    settleSteer: runtimeIntents.settleSteer,
    enqueueFollowUp: followUps.enqueueFollowUp,
    cancelQueuedFollowUp: followUps.cancelQueuedFollowUp,
    listQueuedFollowUps: followUps.listQueuedFollowUps,
    listQueuedFollowUpHeads: followUps.listQueuedFollowUpHeads,
    holdQueuedFollowUps: followUps.holdQueuedFollowUps,
    listRequestResponses: runtimeIntents.listRequestResponses,
    listSteerIntents: runtimeIntents.listSteerIntents,
    promoteNextFollowUp: followUps.promoteNextFollowUp,
    recoverWorker: workerRecovery.recoverWorker,
    releaseDispatchAfterCleanup: workerRecovery.releaseDispatchAfterCleanup,
    releaseRetiredDispatches: workerRecovery.releaseRetiredDispatches,
    recordSideChatBringBack: sideChats.recordSideChatBringBack,
    consumeSideChatBringBack: sideChats.consumeSideChatBringBack,
    readPendingSideChatBringBack: sideChats.readPendingSideChatBringBack,
    deleteSideChatTask: sideChats.deleteSideChatTask,
    createConversationFork: conversationForks.createConversationFork,
    readConversationForks: conversationForks.readConversationForks,
    readConversationForkContext: conversationForks.readConversationForkContext,
    acquireOwnerEpoch: workerRecovery.acquireOwnerEpoch,
    readWorkspacePayload: conversationReads.readWorkspacePayload,
    pageEvents: conversationReads.pageEvents,
    listProjects: projectReads.listProjects,
    getProject: projectReads.getProject,
    listTasks: projectReads.listTasks,
    readTaskDetail: projectReads.readTaskDetail,
    listNativeAgentSessions: conversationReads.listNativeAgentSessions,
    listPendingRuntimeRequests: conversationReads.listPendingRuntimeRequests,
    readConversationPage: conversationReads.readConversationPage,
    readTaskSnapshot: projectReads.readTaskSnapshot,
    createDelegation: delegations.createDelegation,
    getDelegation: delegations.getDelegation,
    getDelegationByChildTask: delegations.getDelegationByChildTask,
    listDelegations: delegations.listDelegations,
    settleDelegation: delegations.settleDelegation,
    setDelegationWake: delegations.setDelegationWake,
    setDelegationPendingRequest: delegations.setDelegationPendingRequest,
    markDelegationRead: delegations.markDelegationRead,
    reopenDelegation: delegations.reopenDelegation,
    requestDelegationCancel: delegations.requestDelegationCancel,
    claimOutboxEffects: outbox.claimOutboxEffects,
    settleOutboxEffect: outbox.settleOutboxEffect,
    readOutboxDueAt: outbox.readOutboxDueAt,
    countDeadOutboxEffects: outbox.countDeadOutboxEffects,
  })
})

/** The store over a SQL client the caller provides; `WorkspaceStoreLive` opens that client on a file. */
export const WorkspaceStoreFromSqlClient = Layer.effect(WorkspaceStore, makeService)

export const WorkspaceStoreLive = (options: { readonly filename: string }) => {
  const sqlLayer = Sqlite.SqliteClient.layer({ filename: options.filename })
  return WorkspaceStoreFromSqlClient.pipe(
    Layer.provide(Layer.mergeAll(sqlLayer, NodeFileSystem.layer, NodePath.layer)),
    // A file that is not a readable SQLite database fails opening or migrating it; name it instead of a driver error.
    Layer.catchCause(cause =>
      Layer.effect(
        WorkspaceStore,
        Effect.failCause(cause).pipe(Effect.mapError(recogniseDamagedDatabase('workspace', options.filename))),
      ),
    ),
  )
}
