import type {
  AutomationRun,
  AutomationView,
  SaveAutomationCommand,
  StartAutomationCommand,
} from '@watchtower/shared/schemas/automation'
import type {
  ConversationFork,
  ConversationForkContext,
  ConversationForkLinks,
  CreateConversationForkCommand,
} from '@watchtower/shared/schemas/conversation-forks'
import type { DelegationList, DelegationRecord } from '@watchtower/shared/schemas/delegation'
import type {
  ApproveDirectorProposalCommand,
  CreateDirectorProposalCommand,
  DirectorChatFacts,
  DirectorChatQuery,
  DirectorLesson,
  DirectorLessonId,
  DirectorLessonView,
  DirectorProposalQuery,
  DirectorProposalView,
  DirectorSettings,
  DismissDirectorProposalCommand,
  SaveDirectorSettingsCommand,
} from '@watchtower/shared/schemas/director'
import type { ChatActivity, ChatActivityQuery } from '@watchtower/shared/schemas/orb-chats'
import type {
  AnswerDirectorSuggestionsCommand,
  DirectorLearningRecord,
  DirectorReading,
  DirectorUserMessage,
  DirectorUserMessageQuery,
  FinishDirectorReadingCommand,
} from '@watchtower/shared/schemas/director-learning'
import type {
  promptConversationMatchesSchema,
  promptConversationSearchSchema,
} from '@watchtower/shared/schemas/prompt-context'
import type {
  ClaimScheduleCommand,
  QueuedScheduleRun,
  RearmScheduleCommand,
  Schedule,
  ScheduleId,
  ScheduleRun,
  ScheduleRunId,
  SettleScheduleRunCommand,
} from '@watchtower/shared/schemas/schedule'
import type { AgentRunId, ConversationId, ProjectId, TaskId } from '@watchtower/shared/schemas/workspace'
import type {
  ClaimOutboxEffectsCommand,
  SettleOutboxEffectCommand,
  WorkspaceOutboxClaim,
} from '@watchtower/shared/schemas/workspace-outbox'
import type {
  BeginRunCommand,
  CheckoutRegistrationReceipt,
  CoachChat,
  CommandReceipt,
  ConsumeSideChatBringBackCommand,
  ConvertDirectoryProjectCommand,
  CreateDelegationCommand,
  CreateTaskCommand,
  DelegationQuery,
  DelegationReceipt,
  DeleteSideChatTaskCommand,
  DispatchClaim,
  DispatchFailureCommand,
  EnqueueFollowUpCommand,
  FollowUpReceipt,
  NativeSessionBinding,
  OwnerEpochAcquisition,
  ProjectRegistrationReceipt,
  PromotedFollowUp,
  QueuedFollowUpHeadPage,
  QueuedFollowUpPage,
  RecordConversationHandoffCommand,
  RecordDriverEventCommand,
  RecordRequestResponseCommand,
  RecordSteerCommand,
  RegisterCheckoutCommand,
  RegisterProjectCommand,
  RenameTaskCommand,
  ReopenDelegationCommand,
  RequestResponsePage,
  SetDelegationPendingRequestCommand,
  SetDelegationWakeCommand,
  SetTaskArchivedCommand,
  SettleDelegationCommand,
  SettleDeliveryCommand,
  SideChatBringBackOutcome,
  SideChatBringBackRecord,
  SteerIntentPage,
  TaskCreationReceipt,
  TaskMutationReceipt,
  WorkspaceCheckoutPageOptions,
  WorkspaceConversationPage,
  WorkspaceConversationPageReadOptions,
  WorkspaceEntityPageOptions,
  WorkspaceEventPage,
  WorkspaceExecutionEvent,
  WorkspaceNativeAgentSessionPage,
  WorkspacePayloadPage,
  WorkspacePayloadReference,
  WorkspacePendingRuntimeRequestPage,
  WorkspaceProjectDetail,
  WorkspaceProjectReadPage,
  WorkspaceReadPageOptions,
  WorkspaceSnapshot,
  WorkspaceTaskDetail,
  WorkspaceTaskPageOptions,
  WorkspaceTaskReadPage,
} from '@watchtower/shared/schemas/workspace-store'
import { WorkspaceStoreError } from '@watchtower/shared/schemas/workspace-store'
import * as Context from 'effect/Context'
import * as Effect from 'effect/Effect'
import type * as Schema from 'effect/Schema'

export interface NativeTurnAcknowledgement {
  readonly ownerEpoch: number
  readonly nativeSessionId: string
  readonly nativeTurnId?: string | undefined
  readonly acknowledgedAt: string
}

export class WorkspaceStore extends Context.Service<
  WorkspaceStore,
  {
    readonly registerProject: (
      command: RegisterProjectCommand | ConvertDirectoryProjectCommand,
    ) => Effect.Effect<ProjectRegistrationReceipt, WorkspaceStoreError>
    readonly checkUnmanagedProjectPath: (path: string) => Effect.Effect<void, WorkspaceStoreError>
    readonly reserveGitInitialization: (path: string, reservationId: string) => Effect.Effect<void, WorkspaceStoreError>
    readonly releaseGitInitialization: (path: string, reservationId: string) => Effect.Effect<void, WorkspaceStoreError>
    readonly registerCheckout: (
      command: RegisterCheckoutCommand,
    ) => Effect.Effect<CheckoutRegistrationReceipt, WorkspaceStoreError>
    readonly createTask: (command: CreateTaskCommand) => Effect.Effect<TaskCreationReceipt, WorkspaceStoreError>
    readonly getCoachChat: () => Effect.Effect<CoachChat | null, WorkspaceStoreError>
    readonly listActiveCoachRuns: (taskId: TaskId) => Effect.Effect<ReadonlyArray<AgentRunId>, WorkspaceStoreError>
    readonly purgeCoachChat: (taskId: TaskId) => Effect.Effect<void, WorkspaceStoreError>
    readonly sweepCoachChats: () => Effect.Effect<void, WorkspaceStoreError>
    readonly renameTask: (command: RenameTaskCommand) => Effect.Effect<TaskMutationReceipt, WorkspaceStoreError>
    readonly setTaskArchived: (
      command: SetTaskArchivedCommand,
    ) => Effect.Effect<TaskMutationReceipt, WorkspaceStoreError>
    readonly beginRun: (command: BeginRunCommand) => Effect.Effect<CommandReceipt, WorkspaceStoreError>
    readonly claimDispatch: (
      runId: AgentRunId,
      ownerEpoch: number,
      claimedAt: string,
    ) => Effect.Effect<DispatchClaim, WorkspaceStoreError>
    readonly bindNativeSession: (
      runId: AgentRunId,
      binding: NativeSessionBinding,
    ) => Effect.Effect<void, WorkspaceStoreError>
    readonly acknowledgeDispatch: (
      runId: AgentRunId,
      acknowledgement: NativeTurnAcknowledgement,
    ) => Effect.Effect<void, WorkspaceStoreError>
    readonly recordDriverEvent: (
      runId: AgentRunId,
      command: RecordDriverEventCommand,
    ) => Effect.Effect<WorkspaceExecutionEvent, WorkspaceStoreError>
    readonly recordConversationHandoff: (
      runId: AgentRunId,
      command: RecordConversationHandoffCommand,
    ) => Effect.Effect<WorkspaceExecutionEvent, WorkspaceStoreError>
    readonly failDispatch: (
      runId: AgentRunId,
      command: DispatchFailureCommand,
    ) => Effect.Effect<void, WorkspaceStoreError>
    readonly requestInterrupt: (
      runId: AgentRunId,
      ownerEpoch: number,
      requestedAt: string,
      /** The app is closing, so the user did not ask this Run to stop. */
      shutdown?: boolean,
    ) => Effect.Effect<void, WorkspaceStoreError>
    readonly recordRequestResponse: (
      command: RecordRequestResponseCommand,
    ) => Effect.Effect<CommandReceipt, WorkspaceStoreError>
    readonly settleRequestResponse: (
      runId: AgentRunId,
      requestId: string,
      outcome: SettleDeliveryCommand,
    ) => Effect.Effect<void, WorkspaceStoreError>
    readonly recordSteer: (command: RecordSteerCommand) => Effect.Effect<CommandReceipt, WorkspaceStoreError>
    readonly settleSteer: (
      runId: AgentRunId,
      commandId: string,
      outcome: SettleDeliveryCommand,
    ) => Effect.Effect<void, WorkspaceStoreError>
    readonly enqueueFollowUp: (command: EnqueueFollowUpCommand) => Effect.Effect<FollowUpReceipt, WorkspaceStoreError>
    readonly cancelQueuedFollowUp: (
      conversationId: ConversationId,
      commandId: string,
    ) => Effect.Effect<void, WorkspaceStoreError>
    readonly listQueuedFollowUps: (
      conversationId: ConversationId,
      options?: WorkspaceReadPageOptions,
    ) => Effect.Effect<QueuedFollowUpPage, WorkspaceStoreError>
    readonly listQueuedFollowUpHeads: (
      options?: WorkspaceReadPageOptions,
    ) => Effect.Effect<QueuedFollowUpHeadPage, WorkspaceStoreError>
    readonly holdQueuedFollowUps: (
      conversationId: ConversationId,
      ownerEpoch: number,
    ) => Effect.Effect<void, WorkspaceStoreError>
    readonly listRequestResponses: (
      taskId: TaskId,
      options?: WorkspaceReadPageOptions,
    ) => Effect.Effect<RequestResponsePage, WorkspaceStoreError>
    readonly listSteerIntents: (
      taskId: TaskId,
      options?: WorkspaceReadPageOptions,
    ) => Effect.Effect<SteerIntentPage, WorkspaceStoreError>
    readonly promoteNextFollowUp: (
      conversationId: ConversationId,
      command: BeginRunCommand,
    ) => Effect.Effect<PromotedFollowUp | null, WorkspaceStoreError>
    readonly recoverWorker: (replacedEpoch: number, recoveredAt: string) => Effect.Effect<number, WorkspaceStoreError>
    /** Releases only the reservation; the Run's uncertain delivery outcome stays in history. */
    readonly releaseDispatchAfterCleanup: (
      runId: AgentRunId,
      ownerEpoch: number,
    ) => Effect.Effect<void, WorkspaceStoreError>
    readonly releaseRetiredDispatches: (ownerEpoch: number) => Effect.Effect<void, WorkspaceStoreError>
    /** Consumed by the parent Conversation's next Run. */
    readonly recordSideChatBringBack: (
      record: SideChatBringBackRecord,
    ) => Effect.Effect<SideChatBringBackOutcome, WorkspaceStoreError>
    /** Consumed once; a retry returns the same record. */
    readonly consumeSideChatBringBack: (
      runId: AgentRunId,
      command: ConsumeSideChatBringBackCommand,
    ) => Effect.Effect<SideChatBringBackRecord | null, WorkspaceStoreError>
    readonly readPendingSideChatBringBack: (
      conversationId: ConversationId,
    ) => Effect.Effect<SideChatBringBackRecord | null, WorkspaceStoreError>
    /** One transaction, idempotent on commandId. */
    readonly createConversationFork: (
      command: CreateConversationForkCommand,
    ) => Effect.Effect<ConversationFork, WorkspaceStoreError>
    /** Newest first. */
    readonly readConversationForks: (
      conversationId: ConversationId,
    ) => Effect.Effect<ConversationForkLinks, WorkspaceStoreError>
    /** Null when the Conversation was not forked. */
    readonly readConversationForkContext: (
      conversationId: ConversationId,
    ) => Effect.Effect<ConversationForkContext | null, WorkspaceStoreError>
    /** `false` when `onlyIfUnused` finds Runs. */
    readonly deleteSideChatTask: (command: DeleteSideChatTaskCommand) => Effect.Effect<boolean, WorkspaceStoreError>
    readonly acquireOwnerEpoch: (recoveredAt: string) => Effect.Effect<OwnerEpochAcquisition, WorkspaceStoreError>
    readonly pageEvents: (
      afterSequence: number,
      limit: number,
      throughSequence?: number,
    ) => Effect.Effect<WorkspaceEventPage, WorkspaceStoreError>
    readonly listProjects: (
      options?: WorkspaceEntityPageOptions,
    ) => Effect.Effect<WorkspaceProjectReadPage, WorkspaceStoreError>
    readonly getProject: (
      projectId: ProjectId,
      options?: WorkspaceCheckoutPageOptions,
    ) => Effect.Effect<WorkspaceProjectDetail, WorkspaceStoreError>
    readonly listTasks: (
      projectId: ProjectId,
      options?: WorkspaceTaskPageOptions,
    ) => Effect.Effect<WorkspaceTaskReadPage, WorkspaceStoreError>
    readonly searchPromptConversations?: (
      request: Schema.Schema.Type<typeof promptConversationSearchSchema>,
    ) => Effect.Effect<Schema.Schema.Type<typeof promptConversationMatchesSchema>, WorkspaceStoreError>
    readonly readTaskDetail: (
      taskId: TaskId,
      options?: WorkspaceEntityPageOptions,
    ) => Effect.Effect<WorkspaceTaskDetail, WorkspaceStoreError>
    readonly listNativeAgentSessions: (
      taskId: TaskId,
      options?: WorkspaceEntityPageOptions,
    ) => Effect.Effect<WorkspaceNativeAgentSessionPage, WorkspaceStoreError>
    readonly listPendingRuntimeRequests: (
      taskId: TaskId,
      afterSequence: number,
      limit: number,
    ) => Effect.Effect<WorkspacePendingRuntimeRequestPage, WorkspaceStoreError>
    readonly readConversationPage: (
      conversationId: ConversationId,
      afterSequence: number,
      limit: number,
      throughSequence?: number,
      options?: WorkspaceConversationPageReadOptions,
    ) => Effect.Effect<WorkspaceConversationPage, WorkspaceStoreError>
    /** Offsets and limits count UTF-16 code units, not bytes. */
    readonly readWorkspacePayload: (
      reference: WorkspacePayloadReference,
      afterOffset: number,
      limit: number,
    ) => Effect.Effect<WorkspacePayloadPage, WorkspaceStoreError>
    readonly readTaskSnapshot: (
      taskId: TaskId,
      runLimit: number,
    ) => Effect.Effect<WorkspaceSnapshot, WorkspaceStoreError>
    /** One transaction, idempotent on commandId. */
    readonly createDelegation: (
      command: CreateDelegationCommand,
    ) => Effect.Effect<DelegationReceipt, WorkspaceStoreError>
    readonly getDelegation: (delegationId: string) => Effect.Effect<DelegationRecord | null, WorkspaceStoreError>
    readonly getDelegationByChildTask: (
      childTaskId: TaskId,
    ) => Effect.Effect<DelegationRecord | null, WorkspaceStoreError>
    readonly listDelegations: (query: DelegationQuery) => Effect.Effect<DelegationList, WorkspaceStoreError>
    readonly settleDelegation: (
      command: SettleDelegationCommand,
    ) => Effect.Effect<DelegationRecord, WorkspaceStoreError>
    readonly setDelegationWake: (
      command: SetDelegationWakeCommand,
    ) => Effect.Effect<DelegationRecord, WorkspaceStoreError>
    readonly setDelegationPendingRequest: (
      command: SetDelegationPendingRequestCommand,
    ) => Effect.Effect<DelegationRecord, WorkspaceStoreError>
    /** A replay with the same child Run is a no-op. */
    readonly reopenDelegation: (
      command: ReopenDelegationCommand,
    ) => Effect.Effect<DelegationRecord, WorkspaceStoreError>
    readonly markDelegationRead: (
      delegationId: string,
      readAt: string,
    ) => Effect.Effect<DelegationRecord, WorkspaceStoreError>
    /** A settled or already-cancelled Delegation is returned unchanged. */
    readonly requestDelegationCancel: (
      delegationId: string,
      requestedAt: string,
    ) => Effect.Effect<DelegationRecord, WorkspaceStoreError>
    /** Oldest first. Fails `stale-epoch` for any owner but the current one. */
    readonly claimOutboxEffects: (
      command: ClaimOutboxEffectsCommand,
    ) => Effect.Effect<WorkspaceOutboxClaim, WorkspaceStoreError>
    /** A replay of a settled entry is a no-op. */
    readonly settleOutboxEffect: (command: SettleOutboxEffectCommand) => Effect.Effect<void, WorkspaceStoreError>
    /** Null when nothing is owed. */
    readonly readOutboxDueAt: () => Effect.Effect<number | null, WorkspaceStoreError>
    /** Dead rows are kept, so this counts every entry ever given up. */
    readonly countDeadOutboxEffects: () => Effect.Effect<number, WorkspaceStoreError>
    readonly getDirectorChat: () => Effect.Effect<CoachChat | null, WorkspaceStoreError>
    readonly readDirectorSettings: () => Effect.Effect<DirectorSettings, WorkspaceStoreError>
    readonly saveDirectorSettings: (command: SaveDirectorSettingsCommand) => Effect.Effect<void, WorkspaceStoreError>
    readonly listDirectorLessons: () => Effect.Effect<ReadonlyArray<DirectorLessonView>, WorkspaceStoreError>
    readonly saveDirectorLesson: (lesson: DirectorLesson) => Effect.Effect<void, WorkspaceStoreError>
    readonly deleteDirectorLesson: (lessonId: DirectorLessonId) => Effect.Effect<void, WorkspaceStoreError>
    /** Unfiltered facts; `directorSkip` decides which chats Director may look at. */
    readonly listDirectorChats: (
      query: DirectorChatQuery,
    ) => Effect.Effect<ReadonlyArray<DirectorChatFacts>, WorkspaceStoreError>
    /** The turns an automatic check covers. */
    readonly recordDirectorCheck: (
      directorRunId: AgentRunId,
      runIds: ReadonlyArray<AgentRunId>,
    ) => Effect.Effect<void, WorkspaceStoreError>
    /** What each chat is doing, the ones that need the user first. Reads only. */
    readonly listChatActivity: (
      query: ChatActivityQuery,
    ) => Effect.Effect<ReadonlyArray<ChatActivity>, WorkspaceStoreError>
    readonly listDirectorProposals: (
      query: DirectorProposalQuery,
    ) => Effect.Effect<ReadonlyArray<DirectorProposalView>, WorkspaceStoreError>
    readonly createDirectorProposal: (
      command: CreateDirectorProposalCommand,
    ) => Effect.Effect<DirectorProposalView, WorkspaceStoreError>
    /** Returns the proposal as `expired`, unsent, when its chat moved on. */
    readonly approveDirectorProposal: (
      command: ApproveDirectorProposalCommand,
    ) => Effect.Effect<DirectorProposalView, WorkspaceStoreError>
    readonly dismissDirectorProposal: (
      command: DismissDirectorProposalCommand,
    ) => Effect.Effect<DirectorProposalView, WorkspaceStoreError>
    /** What the user wrote, newest first: never the words of an agent, another chat or an automation. */
    readonly listDirectorUserMessages: (
      query: DirectorUserMessageQuery,
    ) => Effect.Effect<ReadonlyArray<DirectorUserMessage>, WorkspaceStoreError>
    readonly getDirectorReading: (runId: AgentRunId) => Effect.Effect<DirectorReading | null, WorkspaceStoreError>
    readonly startDirectorReading: (reading: DirectorReading) => Effect.Effect<void, WorkspaceStoreError>
    readonly readDirectorLearning: () => Effect.Effect<DirectorLearningRecord, WorkspaceStoreError>
    readonly finishDirectorReading: (command: FinishDirectorReadingCommand) => Effect.Effect<void, WorkspaceStoreError>
    /** A rejection skips the ones already answered. */
    readonly answerDirectorSuggestions: (
      command: AnswerDirectorSuggestionsCommand,
    ) => Effect.Effect<void, WorkspaceStoreError>
    readonly listSchedules: () => Effect.Effect<ReadonlyArray<Schedule>, WorkspaceStoreError>
    /** Records the due start and arms the next one. Null when the schedule changed or was already claimed. */
    readonly claimSchedule: (command: ClaimScheduleCommand) => Effect.Effect<ScheduleRun | null, WorkspaceStoreError>
    /** Corrects a due time still ahead. Does nothing when the schedule changed or was claimed meanwhile. */
    readonly rearmSchedule: (command: RearmScheduleCommand) => Effect.Effect<void, WorkspaceStoreError>
    /** Null once settled or deleted. */
    readonly getQueuedScheduleRun: (
      runId: ScheduleRunId,
    ) => Effect.Effect<QueuedScheduleRun | null, WorkspaceStoreError>
    /** A replay of a settled run is a no-op. */
    readonly settleScheduleRun: (command: SettleScheduleRunCommand) => Effect.Effect<void, WorkspaceStoreError>
    /** Newest first. */
    readonly listAutomations: () => Effect.Effect<ReadonlyArray<AutomationView>, WorkspaceStoreError>
    /** The automation and its schedule together. A save that leaves the timing alone keeps the next start. */
    readonly saveAutomation: (command: SaveAutomationCommand) => Effect.Effect<void, WorkspaceStoreError>
    readonly deleteAutomation: (automationId: ScheduleId) => Effect.Effect<void, WorkspaceStoreError>
    /** Starts it now, paused or not. The next due time stays. */
    readonly startAutomation: (command: StartAutomationCommand) => Effect.Effect<void, WorkspaceStoreError>
    /** The latest starts, newest first. */
    readonly listAutomationRuns: (
      automationId: ScheduleId,
    ) => Effect.Effect<ReadonlyArray<AutomationRun>, WorkspaceStoreError>
  }
>()('watchtower/core/WorkspaceStore') {}

export function convertDirectoryProject(
  store: WorkspaceStore['Service'],
  command: Omit<ConvertDirectoryProjectCommand, '_tag'>,
): Effect.Effect<ProjectRegistrationReceipt, WorkspaceStoreError> {
  return store.registerProject({ ...command, _tag: 'ConvertDirectoryProject' })
}
