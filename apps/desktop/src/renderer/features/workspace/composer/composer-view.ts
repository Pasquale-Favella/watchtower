import type { AgentAccessMode, AgentRun } from '@watchtower/shared/schemas/execution'
import type {
  ConversationId,
  ProjectId,
  TaskId,
  WorkspaceCheckout,
  WorkspaceCheckoutId,
} from '@watchtower/shared/schemas/workspace'
import type {
  WorkspaceConnection,
  WorkspaceConnectionInspection,
} from '@watchtower/shared/schemas/workspace-connections'
import type { QueuedFollowUp, WorkspaceNativeAgentSession } from '@watchtower/shared/schemas/workspace-store'

import { type Remote, remoteErrorMessage } from '@/renderer/platform/lib/remote.js'

import { visibleQueuedFollowUps } from '../delegation/delegation-status.js'
import type { WorkspaceComposerPreference } from '../drafts/draft-machine.js'
import type { WorkspaceCommandInput, WorkspaceRequest, WorkspaceResult } from '../lib.js'
import { resolveAccessMode } from '../model-picker/access-mode.js'
import { configOptionsForModel, configValuesForOptions } from '../model-picker/config-values.js'
import type { PendingStartRecord } from '../pending-start/pending-start-machine.js'
import { activeGoalControl, parseWorkspacePromptCommand } from '../prompt/prompt-command.js'
import { promptWithAttachments } from '../prompt/prompt-editor.js'
import { promptWithReviewComments } from '../review/review-comments.js'
import { sideChatCommandBlock } from '../side-chat/status.js'
import type { CheckoutMode } from './checkout-strip-state.js'
import {
  boundConversationSession,
  canOpenAgentPicker,
  canSwitchAgentConnection,
  type ComposerAwaiting,
  composerPlaceholder,
  connectionHandoffTarget,
  conversationAgentChoice,
  currentConversationRuns,
  isRunActive,
  isStopPrimary,
  latestConversationCheckoutId,
  latestUnresolvedRun,
  pausedFollowUpHead,
  targetSelectionError,
  validateResumeSelection,
} from './composer-state.js'
import { type InitialCheckoutChoice, initialWorktreeError } from './initial-checkout-machine.js'

/**
 * The composer's view model: everything WorkspaceComposer shows and submits, computed from what its hooks read. It is
 * pure and staged, because three reads depend on what the earlier stages decide:
 *
 * 1. `composerTarget`: which checkout, session and agent the next message goes to (feeds the branch read and the
 *    connection inspection);
 * 2. `composerInspection`: the selected agent's inspection, narrowed by what its native session reported (feeds the
 *    agent choice);
 * 3. `composerControls`: what can be sent, stopped, steered or switched, and the notices that say why not.
 *
 * `resolveComposerSubmit` turns a submit into one action, and the command builders shape what the actions send.
 */

type ProjectRead = WorkspaceResult<'workspace:getProject'>
type SnapshotRead = WorkspaceResult<'workspace:readTaskSnapshot'>
type SessionsRead = WorkspaceResult<'workspace:listNativeAgentSessions'>
type FollowUpsRead = WorkspaceResult<'workspace:listQueuedFollowUps'>
type BranchesRead = WorkspaceResult<'workspace:listBranches'>
type PendingRequestsRead = WorkspaceResult<'workspace:listPendingRuntimeRequests'>
type PromptAttachments = Parameters<typeof promptWithAttachments>[1]
type ReviewComments = Parameters<typeof promptWithReviewComments>[1]

// ── Stage 1: target ──────────────────────────────────────────────────────────

export interface ComposerTargetInput {
  readonly projectId: ProjectId
  readonly conversationId: ConversationId
  readonly coach: boolean
  readonly allowInitialCheckoutChoice: boolean
  readonly project: ProjectRead | null
  readonly snapshot: SnapshotRead | null
  readonly sessions: SessionsRead | null
  readonly connections: readonly WorkspaceConnection[] | null
  readonly preferences: WorkspaceComposerPreference | null
  /** The worktree this composer created for the chat's first message. */
  readonly createdCheckout: WorkspaceCheckout | null
  /** What the user picked in this composer; blank or null when nothing was picked. */
  readonly picked: {
    readonly connectionId: string
    readonly modelId: string | null
    readonly modeId: string | null
  }
}

export function composerTarget(input: ComposerTargetInput) {
  const { conversationId, project, snapshot, preferences, createdCheckout } = input
  const allRuns = snapshot?.runs ?? []
  const runContexts = snapshot?.runContexts ?? []
  const checkoutChoices = project
    ? [project.mainCheckout, ...project.otherCheckouts].filter(checkout => !checkout.archivedAt)
    : []
  if (project && createdCheckout && !checkoutChoices.some(checkout => checkout.id === createdCheckout.id))
    checkoutChoices.push(createdCheckout)
  // A "No project" chat starts from the scratch root but runs in a folder of its own that the server picked,
  // so its newest Run, not the saved preference or the Project's checkout list, names where it works.
  const boundScratchCheckoutId = project?.project.isScratch
    ? latestConversationCheckoutId(allRuns, runContexts, conversationId)
    : undefined
  const availableCheckoutIds = new Set(checkoutChoices.map(checkout => checkout.id))
  if (boundScratchCheckoutId) availableCheckoutIds.add(boundScratchCheckoutId)
  const sessionChoices = input.sessions?.items ?? []
  // The checkout is fixed when the chat starts; only its branch can change afterwards.
  const preferredCheckout =
    checkoutChoices.find(checkout => checkout.id === (createdCheckout?.id ?? preferences?.checkoutId)) ??
    checkoutChoices[0]
  const detectedConnectionIds = new Set(input.connections?.map(item => item.connectionId) ?? [])
  const requestedConnectionId = input.picked.connectionId || preferences?.connectionId || ''
  const preferredConnectionId = detectedConnectionIds.has(requestedConnectionId) ? requestedConnectionId : ''
  const continuation = boundConversationSession(
    allRuns,
    sessionChoices,
    conversationId,
    boundScratchCheckoutId ?? preferredCheckout?.id ?? '',
    detectedConnectionIds,
  )
  const handoffTarget = connectionHandoffTarget(continuation, preferredConnectionId)
  // A fresh session asked for while `resumeSessionId` was current is spent once a newer session runs in this
  // Conversation. Until the snapshot arrives that is unknown, so the request is not announced yet.
  const freshFromSessionId = preferences?.resumeSessionId
  const runConversationIds = new Map(runContexts.map(context => [context.runId, context.conversationId] as const))
  const latestSessionId = allRuns
    .filter(run => runConversationIds.get(run.id) === conversationId && run.sessionId)
    .sort((left, right) => right.submittedAt.localeCompare(left.submittedAt))[0]?.sessionId
  const freshRequestSpent = Boolean(
    freshFromSessionId && (snapshot === null || (latestSessionId && latestSessionId !== freshFromSessionId)),
  )
  const freshSessionRequested =
    (preferences?.resumeNativeContext === false && !freshRequestSpent) || handoffTarget !== null
  // A started chat continues its agent session and stays with that agent.
  const resumeMode = continuation !== null && !freshSessionRequested
  const selectedSession = resumeMode ? continuation : null
  const checkoutId: WorkspaceCheckoutId | '' =
    (resumeMode && selectedSession?.checkoutId) || boundScratchCheckoutId || preferredCheckout?.id || ''
  const activeCheckout = checkoutChoices.find(checkout => checkout.id === checkoutId) ?? null
  const branchRequest: WorkspaceRequest<'workspace:listBranches'> | null =
    !input.coach &&
    activeCheckout &&
    activeCheckout.kind !== 'directory' &&
    project &&
    (!project.project.isScratch || input.allowInitialCheckoutChoice)
      ? { projectId: input.projectId, checkoutId: activeCheckout.id }
      : null
  const connectionId = (resumeMode && selectedSession?.connectionId) || preferredConnectionId
  const selectedConnection = input.connections?.find(item => item.connectionId === connectionId) ?? null
  const lastChoice = conversationAgentChoice({ runs: allRuns, contexts: runContexts, conversationId, connectionId })
  const byId = new Map(sessionChoices.map(session => [session.id, session]))
  const observedSession: WorkspaceNativeAgentSession | undefined =
    resumeMode && selectedSession
      ? selectedSession
      : [...allRuns]
          .sort((a, b) => b.submittedAt.localeCompare(a.submittedAt))
          .map(run => (run.sessionId ? byId.get(run.sessionId) : undefined))
          .find(
            session =>
              session?.conversationId === conversationId &&
              session.connectionId === connectionId &&
              session.checkoutId === checkoutId &&
              session.capabilities,
          )
  const contextComplete = Boolean(
    snapshot && !snapshot.runCoverage?.truncated && snapshot.runCoverage?.returned === runContexts.length,
  )
  const runs = snapshot ? currentConversationRuns(snapshot.runs, runContexts, conversationId) : []
  const activeRun = runs.find(isRunActive) ?? null
  return {
    checkoutChoices,
    availableCheckoutIds,
    sessionChoices,
    detectedConnectionIds,
    continuation,
    handoffTarget,
    freshSessionRequested,
    resumeMode,
    selectedSession,
    checkoutId,
    activeCheckout,
    branchRequest,
    connectionId,
    /** The connection the user asked for, before falling back to the session's own. */
    requestedConnectionId: resumeMode && selectedSession ? selectedSession.connectionId : requestedConnectionId,
    selectedConnection,
    chosenModelId: input.picked.modelId ?? preferences?.modelId ?? lastChoice.modelId,
    chosenModeId: input.picked.modeId ?? preferences?.modeId ?? lastChoice.modeId,
    observedSession,
    projectIsScratch: project ? project.project.isScratch : null,
    runContexts,
    contextComplete,
    runs,
    latestGoal: [...runs].sort((left, right) => right.submittedAt.localeCompare(left.submittedAt))[0]?.goal ?? null,
    activeRun,
    activeRunContext: activeRun ? (runContexts.find(context => context.runId === activeRun.id) ?? null) : null,
    unresolvedRun: latestUnresolvedRun(runs),
  }
}

export type ComposerTarget = ReturnType<typeof composerTarget>

// ── Stage 2: inspection ──────────────────────────────────────────────────────

/** The selected agent's inspection, with the models, modes and options its native session reported in their place. */
export function composerInspection(
  inspection: WorkspaceConnectionInspection | null,
  target: Pick<ComposerTarget, 'connectionId' | 'observedSession'>,
): WorkspaceConnectionInspection | null {
  const current = inspection?.connectionId === target.connectionId ? inspection : null
  const observed = target.observedSession?.capabilities
  if (!current || !observed) return current
  return {
    ...current,
    capabilities: {
      ...current.capabilities,
      models: observed.models.length
        ? { state: 'session-scoped' as const, items: observed.models }
        : current.capabilities.models,
      modes: observed.modes.length
        ? { state: 'session-scoped' as const, items: observed.modes }
        : current.capabilities.modes,
      configOptions: observed.configOptions ?? current.capabilities.configOptions,
    },
  }
}

// ── Stage 3: controls ────────────────────────────────────────────────────────

/** A read the composer waits for before it enables anything. */
export type ComposerRead = Remote<unknown>

export interface ComposerControlsInput {
  readonly taskId: TaskId
  readonly conversationId: ConversationId
  readonly coach: boolean
  readonly embedded: boolean
  readonly allowInitialCheckoutChoice: boolean
  readonly target: ComposerTarget
  readonly inspected: WorkspaceConnectionInspection | null
  /** The model and mode the agent picker resolved for the selected connection. */
  readonly agentChoice: { readonly modelId: string; readonly modeId: string }
  readonly preferences: WorkspaceComposerPreference | null
  readonly defaultAccessMode: AgentAccessMode
  readonly connections: readonly WorkspaceConnection[] | null
  readonly draft: string
  readonly attachments: PromptAttachments
  readonly reviewComments: ReviewComments
  readonly sessions: SessionsRead | null
  readonly followUps: FollowUpsRead | null
  readonly branches: BranchesRead | null
  readonly pendingRequests: PendingRequestsRead | null
  /** The running agent's inspection, which stop and steer read. */
  readonly runConnection: WorkspaceConnectionInspection | null
  readonly pendingStart: PendingStartRecord | null
  readonly pendingStoreError: string | null
  /** A submission is waiting for its outcome. */
  readonly submissionPending: boolean
  readonly steerPending: boolean
  readonly initialCheckout: {
    readonly mode: CheckoutMode
    readonly baseBranch: string | null
    readonly preparing: boolean
  }
  /** The snapshot, project, connections, sessions and follow-up reads, in the order their errors are shown. */
  readonly reads: readonly ComposerRead[]
}

function pendingAgentHandoffMessage(currentAgent: string, nextAgent: string, model: string): string {
  return `Current agent: ${currentAgent}. Next agent: ${nextAgent} · ${model}. The next message starts a new session and receives a bounded handoff.`
}

function runConnectionSupports(
  input: Pick<ComposerControlsInput, 'runConnection'>,
  target: ComposerTarget,
  capability: 'interrupt' | 'steer',
): boolean {
  const context = target.activeRunContext
  const connection = input.runConnection
  return Boolean(
    context &&
    connection?.connectionId === context.connectionId &&
    connection.driverId === context.driverId &&
    connection.capabilities[capability].support === 'supported',
  )
}

export function composerControls(input: ComposerControlsInput) {
  const { target, inspected, preferences, followUps, sessions } = input
  const { activeRun, activeCheckout, selectedSession, resumeMode, handoffTarget, selectedConnection } = target
  const capabilities = inspected?.capabilities
  const { modelId } = input.agentChoice
  const declaredConfigOptions = capabilities?.configOptions ?? []
  const configOptions = configOptionsForModel(
    declaredConfigOptions,
    capabilities?.models.items.find(model => model.id === modelId),
  )
  const configValues = preferences?.configValues ?? {}
  const submittedConfigValues = configValuesForOptions(configOptions, configValues)
  const validatedSession =
    selectedSession && sessions && !sessions.truncated && sessions.nextAfterId === null
      ? validateResumeSelection(
          {
            taskId: input.taskId,
            conversationId: input.conversationId,
            checkoutId: selectedSession.checkoutId,
            driverId: selectedSession.driverId,
            connectionId: selectedSession.connectionId,
            nativeSessionId: selectedSession.nativeSessionId,
            generation: selectedSession.generation,
          },
          target.sessionChoices,
          target.availableCheckoutIds,
        )
      : null
  const choosingInitialCheckout =
    input.allowInitialCheckoutChoice && target.contextComplete && target.runs.length === 0 && !resumeMode
  let shownCheckoutMode: CheckoutMode = activeCheckout?.kind === 'worktree' ? 'worktree' : 'local'
  if (choosingInitialCheckout) shownCheckoutMode = input.initialCheckout.mode
  const initialChoice: InitialCheckoutChoice | null = activeCheckout
    ? {
        mode: input.initialCheckout.mode,
        checkout: activeCheckout,
        baseBranch: input.initialCheckout.baseBranch ?? input.branches?.current ?? null,
        branches: input.branches,
      }
    : null
  const checkoutError = choosingInitialCheckout && initialChoice ? initialWorktreeError(initialChoice) : null
  const queueExhaustive = Boolean(followUps && !followUps.truncated && followUps.nextAfterPosition === null)
  const queuedCount = followUps?.items.length ?? 0
  const access = resolveAccessMode(preferences?.accessMode ?? input.defaultAccessMode, inspected?.accessModes)
  const selectedModelLabel = modelId
    ? (capabilities?.models.items.find(model => model.id === modelId)?.label ?? modelId)
    : 'Default model'
  const submitSupport = resumeMode ? capabilities?.loadSession : capabilities?.openSession
  const submitAvailable = Boolean(
    selectedConnection &&
    inspected &&
    inspected.driverId === selectedConnection.driverId &&
    submitSupport?.support === 'supported' &&
    capabilities?.submit.support === 'supported',
  )
  const attachmentBlocked = input.attachments.some(item =>
    item.mediaType.startsWith('image/') ? !capabilities?.promptContent?.images : !capabilities?.promptContent?.files,
  )
  const busy = activeRun !== null
  const pendingStart = Boolean(input.pendingStart)
  const canSwitchConnection = canSwitchAgentConnection({
    busy,
    queueExhaustive,
    queuedCount,
    pendingStart,
    submissionPending: input.submissionPending,
  })
  const agentPickerDisabled = !canOpenAgentPicker({
    queueExhaustive,
    pendingStart,
    submissionPending: input.submissionPending,
    handoffPendingRun: busy && handoffTarget !== null,
  })
  let lockedConnectionId: string | undefined
  if (busy)
    lockedConnectionId = target.activeRunContext?.connectionId ?? selectedSession?.connectionId ?? target.connectionId
  else if (queuedCount > 0) lockedConnectionId = target.connectionId || followUps?.items[0]?.connectionId
  let freshSessionMessage: string
  if (handoffTarget) {
    const currentAgent =
      input.connections?.find(item => item.connectionId === handoffTarget.connectionId)?.label ?? 'the current agent'
    freshSessionMessage = pendingAgentHandoffMessage(
      currentAgent,
      selectedConnection?.label ?? target.connectionId,
      selectedModelLabel,
    )
  } else if (busy) {
    freshSessionMessage =
      'After this Run ends, the next message starts a fresh agent session. Earlier messages remain in this Conversation.'
  } else {
    freshSessionMessage = 'The next message starts a fresh agent session. Earlier messages remain in this Conversation.'
  }
  const targetError = targetSelectionError({
    connectionId: target.requestedConnectionId,
    detectedConnectionIds: target.detectedConnectionIds,
    inspected: inspected ? { canSubmit: submitAvailable } : null,
  })
  const blocked = !target.contextComplete || pendingStart || Boolean(input.pendingStoreError)
  const actionStateReady = input.reads.every(read => read._tag === 'Ready' && read.staleError === null)
  let submissionHint = ''
  if (targetError) submissionHint = targetError
  else if (!selectedConnection) submissionHint = 'Choose an agent below to continue.'
  else if (inspected && resumeMode && !validatedSession)
    submissionHint = "This chat's agent session could not be confirmed. Start a new chat to continue."
  else if (inspected && !submitAvailable) submissionHint = 'The selected agent cannot continue this chat.'
  const stopSupported = runConnectionSupports(input, target, 'interrupt')
  const steerAvailable = Boolean(activeRun?.nativeTurnId) && runConnectionSupports(input, target, 'steer')
  const awaiting: ComposerAwaiting =
    activeRun?.status === 'awaitingInput'
      ? (input.pendingRequests?.items
          .filter(item => item.runId === activeRun.id && item.request.generation === activeRun.generation)
          .sort((a, b) => a.sequence - b.sequence)[0]?.request.kind ?? null)
      : null
  const prompt = promptWithReviewComments(promptWithAttachments(input.draft, input.attachments), input.reviewComments)
  const hasContent = Boolean(prompt)
  const canStop = Boolean(activeRun && stopSupported)
  // A plain folder has no branches or worktrees to choose; a chat without a folder has no checkout strip at all.
  const showCheckoutStrip = Boolean(
    !input.coach &&
    !input.embedded &&
    activeCheckout &&
    activeCheckout.kind !== 'directory' &&
    target.projectIsScratch !== null &&
    (!target.projectIsScratch || choosingInitialCheckout),
  )
  const sendDisabled =
    !hasContent ||
    attachmentBlocked ||
    !actionStateReady ||
    blocked ||
    pendingStart ||
    Boolean(input.pendingStoreError) ||
    input.submissionPending ||
    Boolean(checkoutError) ||
    input.initialCheckout.preparing ||
    (busy
      ? target.freshSessionRequested || (!queueExhaustive && (!steerAvailable || input.steerPending))
      : !submitAvailable || (resumeMode && !validatedSession))
  return {
    declaredConfigOptions,
    configValues,
    submittedConfigValues,
    validatedSession,
    choosingInitialCheckout,
    shownCheckoutMode,
    initialChoice,
    checkoutError,
    queueExhaustive,
    access,
    submitAvailable,
    /** The selected agent can open a new session, which a side chat needs. */
    canOpenSession: capabilities?.openSession.support === 'supported' && capabilities.submit.support === 'supported',
    attachmentBlocked,
    busy,
    canSwitchConnection,
    agentPickerDisabled,
    lockedConnectionId,
    freshSessionMessage,
    targetError,
    blocked,
    actionStateReady,
    loadingMessage: input.reads.map(remoteErrorMessage).find(message => message !== null) || 'Loading chat…',
    submissionHint,
    promptCommands: target.observedSession?.capabilities?.commands ?? [],
    steerAvailable,
    awaiting,
    placeholder: composerPlaceholder({ busy, awaiting, canSteer: steerAvailable, hideFileMentions: input.coach }),
    prompt,
    canStop,
    stopPrimary: isStopPrimary({ busy, canStop, hasContent }),
    pausedQueueHead: pausedFollowUpHead(followUps?.items ?? []),
    queuedPrompts: visibleQueuedFollowUps(followUps?.items ?? []),
    showCheckoutStrip,
    sendDisabled,
  }
}

export type ComposerControls = ReturnType<typeof composerControls>

// ── Submit ───────────────────────────────────────────────────────────────────

export type ComposerSubmitAction =
  | { readonly kind: 'none' }
  | { readonly kind: 'error'; readonly message: string }
  | { readonly kind: 'open-agent-picker'; readonly query: string }
  | { readonly kind: 'fresh-session'; readonly nativeSessionId: string }
  | { readonly kind: 'goal'; readonly prompt: string }
  | { readonly kind: 'side-chat'; readonly prompt: string }
  | { readonly kind: 'enqueue'; readonly prompt: string }
  | { readonly kind: 'prepare-worktree'; readonly prompt: string; readonly choice: InitialCheckoutChoice }
  | { readonly kind: 'start'; readonly checkoutId: WorkspaceCheckoutId; readonly prompt: string }

export interface ComposerSubmitInput {
  readonly draft: string
  readonly coach: boolean
  readonly embedded: boolean
  readonly attachmentCount: number
  readonly reviewCommentCount: number
  readonly target: ComposerTarget
  readonly controls: ComposerControls
  readonly runConnection: WorkspaceConnectionInspection | null
  readonly pendingStart: boolean
  readonly pendingStoreError: string | null
  readonly submissionPending: boolean
  readonly followUpsError: string | null
  readonly queuedCount: number
  /** A worktree for the first message is being created right now. */
  readonly preparingCheckout: boolean
}

const none: ComposerSubmitAction = { kind: 'none' }
const failure = (message: string): ComposerSubmitAction => ({ kind: 'error', message })

/** What pressing Enter (or Send) does with the current draft. */
export function resolveComposerSubmit(input: ComposerSubmitInput): ComposerSubmitAction {
  const { target, controls } = input
  const promptCommand = parseWorkspacePromptCommand(input.draft, controls.promptCommands)
  const waiting = input.pendingStart || Boolean(input.pendingStoreError) || input.submissionPending
  if (promptCommand?.kind === 'model') {
    if (!controls.agentPickerDisabled) return { kind: 'open-agent-picker', query: promptCommand.query }
    if (controls.busy && target.handoffTarget)
      return failure('Wait until the active Run ends before switching connections.')
    if (input.pendingStart || input.submissionPending)
      return failure('Wait until the pending message is confirmed before changing agents.')
    if (input.followUpsError) return failure('The follow-up queue could not be confirmed before changing agents.')
    return failure('Wait until the complete follow-up queue is available before changing agents.')
  }
  if (promptCommand?.kind === 'clear') {
    if (controls.blocked || waiting) return none
    if (!controls.queueExhaustive)
      return failure('Wait until the complete follow-up queue is available before starting a fresh agent session.')
    if (input.queuedCount > 0) return failure('Send or remove queued messages before starting a fresh agent session.')
    if (!target.continuation) return failure('This Conversation already starts with a fresh agent session.')
    return { kind: 'fresh-session', nativeSessionId: target.continuation.nativeSessionId }
  }
  if (activeGoalControl(promptCommand) && promptCommand?.kind === 'native') {
    const context = target.activeRunContext
    const connection = input.runConnection
    if (
      !controls.actionStateReady ||
      controls.blocked ||
      waiting ||
      !target.activeRun ||
      !context ||
      connection?.connectionId !== context.connectionId ||
      connection.driverId !== context.driverId ||
      connection.capabilities.steer.support !== 'supported'
    )
      return failure(
        'The active agent goal cannot be controlled until this Run is confirmed and its connection is ready.',
      )
    return { kind: 'goal', prompt: promptCommand.prompt }
  }
  if (!input.coach && (promptCommand?.kind === 'side' || promptCommand?.kind === 'btw')) {
    if (!controls.actionStateReady || controls.blocked || waiting) return none
    const block = sideChatCommandBlock({
      embedded: input.embedded,
      attachmentCount: input.attachmentCount + input.reviewCommentCount,
    })
    return block ? failure(block.reason) : { kind: 'side-chat', prompt: promptCommand.prompt }
  }
  const { prompt } = controls
  if (
    !prompt ||
    controls.attachmentBlocked ||
    !controls.actionStateReady ||
    controls.blocked ||
    waiting ||
    controls.checkoutError ||
    input.preparingCheckout
  )
    return none
  if (controls.busy) {
    if (target.freshSessionRequested || !controls.queueExhaustive || !target.checkoutId || !target.selectedConnection)
      return none
    return { kind: 'enqueue', prompt }
  }
  if (controls.targetError) return failure(controls.targetError)
  if (!controls.submitAvailable || !target.checkoutId || !target.selectedConnection) return none
  if (target.resumeMode && !controls.validatedSession) return none
  if (controls.choosingInitialCheckout && controls.initialChoice?.mode === 'worktree')
    return { kind: 'prepare-worktree', prompt, choice: controls.initialChoice }
  return { kind: 'start', checkoutId: target.checkoutId, prompt }
}

// ── Commands ─────────────────────────────────────────────────────────────────

export interface ComposerCommandScope {
  readonly taskId: TaskId
  readonly conversationId: ConversationId
}

function agentFields(controls: ComposerControls, agentChoice: { readonly modelId: string; readonly modeId: string }) {
  return {
    modelId: agentChoice.modelId || null,
    modeId: agentChoice.modeId || null,
    accessMode: controls.access.mode,
    ...(Object.keys(controls.submittedConfigValues).length > 0 ? { configValues: controls.submittedConfigValues } : {}),
  }
}

/** The first message of a session, or the next one in the session the chat continues. */
export function startRunCommand(input: {
  readonly scope: ComposerCommandScope
  readonly commandId: string
  readonly checkoutId: WorkspaceCheckoutId
  readonly prompt: string
  readonly attachments: PromptAttachments
  readonly connection: WorkspaceConnection
  readonly controls: ComposerControls
  readonly agentChoice: { readonly modelId: string; readonly modeId: string }
}): WorkspaceRequest<'workspace:startRun'> {
  const session = input.controls.validatedSession
  return {
    commandId: input.commandId,
    taskId: input.scope.taskId,
    conversationId: input.scope.conversationId,
    checkoutId: input.checkoutId,
    generation: session?.generation ?? 1,
    driverId: session?.driverId ?? input.connection.driverId,
    connectionId: session?.connectionId ?? input.connection.connectionId,
    prompt: input.prompt,
    attachments: [...input.attachments],
    ...agentFields(input.controls, input.agentChoice),
    nativeSessionId: session?.nativeSessionId ?? null,
    retryOfRunId: null,
  }
}

/** A follow-up queued behind the active Run. */
export function enqueueFollowUpCommand(input: {
  readonly scope: ComposerCommandScope
  readonly commandId: string
  readonly prompt: string
  readonly attachments: PromptAttachments
  readonly target: ComposerTarget
  readonly controls: ComposerControls
  readonly agentChoice: { readonly modelId: string; readonly modeId: string }
}): WorkspaceRequest<'workspace:enqueueFollowUp'> | null {
  const { target, controls } = input
  if (!target.checkoutId || !target.selectedConnection) return null
  return {
    commandId: input.commandId,
    taskId: input.scope.taskId,
    conversationId: input.scope.conversationId,
    checkoutId: target.checkoutId,
    generation: controls.validatedSession?.generation ?? target.activeRun?.generation ?? 1,
    nativeSessionId: controls.validatedSession?.nativeSessionId ?? null,
    prompt: input.prompt,
    attachments: [...input.attachments],
    driverId: target.selectedConnection.driverId,
    connectionId: target.connectionId,
    ...agentFields(controls, input.agentChoice),
  }
}

/** A message into the running turn: a steer carries the draft's attachments, a goal control none. */
export function steerCommand(input: {
  readonly commandId: string
  readonly run: Pick<AgentRun, 'id' | 'generation' | 'nativeTurnId'>
  readonly message: string
  readonly attachments: PromptAttachments
}): WorkspaceCommandInput<'workspace:steer'> {
  return {
    commandId: input.commandId,
    runId: input.run.id,
    generation: input.run.generation,
    ...(input.run.nativeTurnId ? { expectedNativeTurnId: input.run.nativeTurnId } : {}),
    message: input.message,
    attachments: [...input.attachments],
  }
}

interface QueuedDispatchContext {
  readonly scope: ComposerCommandScope
  readonly target: ComposerTarget
}

/** The resume selection a queued follow-up runs with, or null when it cannot run now. */
export function queuedDispatchTarget(item: QueuedFollowUp, { scope, target }: QueuedDispatchContext) {
  const checkoutId = item.checkoutId ?? (target.checkoutId ? target.checkoutId : null)
  const driverId = item.driverId ?? target.selectedSession?.driverId ?? target.selectedConnection?.driverId
  const connectionId = item.connectionId ?? target.selectedSession?.connectionId ?? target.connectionId
  if (!checkoutId || !driverId || !connectionId) return null
  const session = item.nativeSessionId
    ? validateResumeSelection(
        {
          taskId: scope.taskId,
          conversationId: scope.conversationId,
          checkoutId,
          driverId,
          connectionId,
          nativeSessionId: item.nativeSessionId,
          generation: item.generation ?? 1,
        },
        target.sessionChoices,
        target.availableCheckoutIds,
      )
    : null
  if (item.nativeSessionId && !session) return null
  return { checkoutId, driverId, connectionId, session }
}

/** Sends a held queued follow-up now, in the session it was queued for or the one the chat continues. */
export function promoteQueuedCommand(
  item: QueuedFollowUp,
  context: QueuedDispatchContext & { readonly commandId: string; readonly controls: ComposerControls },
): WorkspaceRequest<'workspace:promoteQueuedFollowUp'> | null {
  const dispatch = queuedDispatchTarget(item, context)
  if (!dispatch) return null
  const validated = context.controls.validatedSession
  const session =
    dispatch.session ??
    (!item.nativeSessionId &&
    validated &&
    validated.checkoutId === dispatch.checkoutId &&
    validated.driverId === dispatch.driverId &&
    validated.connectionId === dispatch.connectionId
      ? validated
      : null)
  return {
    commandId: context.commandId,
    taskId: context.scope.taskId,
    conversationId: context.scope.conversationId,
    checkoutId: dispatch.checkoutId,
    generation: item.generation ?? session?.generation ?? 1,
    driverId: dispatch.driverId,
    connectionId: dispatch.connectionId,
    prompt: item.prompt,
    attachments: item.attachments ?? [],
    modelId: item.modelId ?? null,
    modeId: item.modeId ?? null,
    ...(item.configValues ? { configValues: item.configValues } : {}),
    ...(item.accessMode ? { accessMode: item.accessMode } : {}),
    nativeSessionId: item.nativeSessionId ?? session?.nativeSessionId ?? null,
    retryOfRunId: null,
  }
}
