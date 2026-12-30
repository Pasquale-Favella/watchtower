import * as NodeFileSystem from '@effect/platform-node/NodeFileSystem'
import * as NodePath from '@effect/platform-node/NodePath'
import * as Sqlite from '@effect/sql-sqlite-node'
import { WorkspaceStore } from '@watchtower/core/ports/workspace-store'
import * as Effect from 'effect/Effect'
import * as FileSystem from 'effect/FileSystem'
import * as Layer from 'effect/Layer'
import * as Path from 'effect/Path'
import * as SqlClient from 'effect/sql/SqlClient'

import { configureOwnedStoreConnection, recogniseDamagedDatabase } from '../owned-store.js'
import { runSqliteMigrations, UnsupportedLedgerSchemaVersion } from '../sqlite-migrations.js'
import { makeAutomations } from './automations.js'
import { makeChatActivity } from './chat-activity.js'
import { makeCoachChats } from './coach-chats.js'
import { makeConversationForks } from './conversation-forks.js'
import { makeConversationReads } from './conversation-reads.js'
import { makeDelegations } from './delegations.js'
import { makeDirector } from './director.js'
import { makeDirectorLearning } from './director-learning.js'
import { makeDispatch } from './dispatch.js'
import { makeDispatchOwnership } from './dispatch-ownership.js'
import { makeFollowUpRows } from './follow-up-rows.js'
import { makeFollowUps } from './follow-ups.js'
import { workspaceMigrations } from './migrations/registry.js'
import { makeOutbox } from './outbox.js'
import { makeProjectReads } from './project-reads.js'
import { makeProjects } from './projects.js'
import { makePromptConversationSearch } from './prompt-conversation-search.js'
import { makeReceipts } from './receipts.js'
import { makeRuntimeIntents } from './runtime-intents.js'
import { makeSchedules } from './schedules.js'
import { makeSideChats } from './side-chats.js'
import { makeGuard, safeError, type WorkspaceStoreContext } from './store-support.js'
import { makeTasks } from './tasks.js'
import { makeWorkerRecovery } from './worker-recovery.js'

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
  const chatActivity = makeChatActivity(ctx)
  const coachChats = makeCoachChats(ctx)
  const dispatchOwnership = makeDispatchOwnership(ctx)
  const sideChats = makeSideChats(ctx, { ...dispatchOwnership, ...outbox })
  const dispatch = makeDispatch(ctx, { ...receipts, ...projects, ...delegations, ...dispatchOwnership, ...sideChats })
  const workerRecovery = makeWorkerRecovery(ctx, { ...delegations, ...sideChats, ...outbox })
  const runtimeIntents = makeRuntimeIntents(ctx, { ...receipts, ...dispatchOwnership })
  const followUps = makeFollowUps(ctx, { ...receipts, ...followUpRows, ...dispatch, ...delegations })
  const schedules = makeSchedules(ctx, outbox)
  const automations = makeAutomations(ctx, schedules)
  const director = makeDirector(ctx, { ...followUps, ...outbox, ...schedules })
  const learning = makeDirectorLearning(ctx, director)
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
    getDirectorChat: director.getDirectorChat,
    readDirectorSettings: director.readDirectorSettings,
    saveDirectorSettings: director.saveDirectorSettings,
    recordDirectorCheck: director.recordDirectorCheck,
    listDirectorLessons: director.listDirectorLessons,
    saveDirectorLesson: director.saveDirectorLesson,
    deleteDirectorLesson: director.deleteDirectorLesson,
    listDirectorChats: director.listDirectorChats,
    listChatActivity: chatActivity.listChatActivity,
    listDirectorProposals: director.listDirectorProposals,
    createDirectorProposal: director.createDirectorProposal,
    approveDirectorProposal: director.approveDirectorProposal,
    dismissDirectorProposal: director.dismissDirectorProposal,
    listDirectorUserMessages: learning.listDirectorUserMessages,
    getDirectorReading: learning.getDirectorReading,
    startDirectorReading: learning.startDirectorReading,
    readDirectorLearning: learning.readDirectorLearning,
    finishDirectorReading: learning.finishDirectorReading,
    answerDirectorSuggestions: learning.answerDirectorSuggestions,
    listSchedules: schedules.listSchedules,
    claimSchedule: schedules.claimSchedule,
    rearmSchedule: schedules.rearmSchedule,
    getQueuedScheduleRun: schedules.getQueuedScheduleRun,
    settleScheduleRun: schedules.settleScheduleRun,
    listAutomations: automations.listAutomations,
    saveAutomation: automations.saveAutomation,
    deleteAutomation: automations.deleteAutomation,
    startAutomation: automations.startAutomation,
    listAutomationRuns: automations.listAutomationRuns,
  })
})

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
