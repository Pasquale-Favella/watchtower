import { useMemo, useRef, useState } from 'react'

import { Button } from '@/renderer/components/ui/button'
import type { WorkspaceRequest } from '@/renderer/features/workspace/lib.js'
import { useErrorToast } from '@/renderer/platform/lib/error-toast.js'
import type { AgentAccessMode } from '@/shared/schemas/execution.js'
import type { ConversationId, Task, WorkspaceCheckoutId } from '@/shared/schemas/workspace.js'
import type { QueuedFollowUp } from '@/shared/schemas/workspace-store.js'

import { useWorkspaceAgentPreferences } from '../model-picker/agent-preferences.js'
import type { CheckoutMode } from './checkout-strip-state.js'
import type { AgentPickerControl } from './AgentPicker.js'
import {
  ComposerActions,
  ComposerAgentPicker,
  ComposerAttachmentNotice,
  ComposerCheckoutStrip,
  ComposerContextStrip,
  ComposerDelegationStrip,
  ComposerInput,
  ComposerNotices,
  ComposerPermissionsChip,
  ComposerRoot,
  ComposerSendButton,
  ComposerStopButton,
} from './Composer.js'
import { errorMessage } from './composer-errors.js'
import { AgentGoalNotice, FreshSessionNotice, QueuedPromptList } from './ConversationNotices.js'
import { startSideChat } from './side-chat-start.js'
import { useCommandIds } from './use-command-ids.js'
import { useComposerAgentSelection } from './use-composer-agent-selection.js'
import { useConversationSubmission } from './use-conversation-submission.js'
import { useInitialCheckoutChoice } from './use-initial-checkout-choice.js'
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
  resolveComposerDispatch,
  shouldSubmitComposerKey,
  targetSelectionError,
  validateResumeSelection,
} from './composer-state.js'
import { configOptionsForModel, configValuesForOptions } from '../model-picker/config-values.js'
import {
  useSelectedConnectionInspection,
  useWorkspaceConnectionCatalog,
  useWorkspaceConnections,
} from '../connections/connection-hooks.js'
import { visibleQueuedFollowUps } from '../delegation/delegation-status.js'
import { WORKSPACE_DRAFT_MAX_LENGTH } from '../drafts/draft-storage.js'
import {
  useCancelQueuedFollowUp,
  useInterruptRun,
  usePromoteQueuedFollowUp,
  useSwitchBranch,
  useWorkspaceBranches,
  useWorkspaceNativeAgentSessions,
  useWorkspacePendingRequests,
  useWorkspaceProject,
  useWorkspaceQueuedFollowUps,
  useWorkspaceTaskSnapshot,
} from '../hooks.js'
import { initialWorktreeError } from './initial-checkout.js'
import type { WorkspaceCommandInput } from '../lib.js'
import { resolveAccessMode } from '../model-picker/access-mode.js'
import { canClearCapturedDraft } from '../pending-start/pending-start-state.js'
import { activeGoalControl, parseWorkspacePromptCommand } from '../prompt/prompt-command.js'
import { usePromptAttachments } from '../prompt/prompt-context-hooks.js'
import { promptWithAttachments } from '../prompt/prompt-editor.js'
import { firstPendingRequest } from '../requests/request-drawer-state.js'
import { promptWithReviewComments, reviewCommentsIncludedInPrompt } from '../review/review-comments.js'
import { useReviewComments } from '../review/use-review-comments.js'
import { useCreateSideChat, useDeleteSideChat } from '../side-chat/hooks.js'
import { sideChatCommandBlock } from '../side-chat/status.js'
import { useAgentChoice } from '../model-picker/use-agent-choice.js'
import { useComposerDraftRef } from './use-composer-draft-ref.js'
import { usePendingStart, useUncertainStartRecovery } from '../pending-start/use-pending-start.js'
import { usePromptHistory } from '../prompt/use-prompt-history.js'
import { useWorkspaceDraft } from '../drafts/use-workspace-draft.js'
import { WorkspaceRequests } from '../requests/WorkspaceRequests.js'

const snapshotRequest = (taskId: Task['id']): WorkspaceRequest<'workspace:readTaskSnapshot'> => ({
  taskId,
  runLimit: 100,
})

function pendingAgentHandoffMessage(currentAgent: string, nextAgent: string, model: string): string {
  return `Current agent: ${currentAgent}. Next agent: ${nextAgent} · ${model}. The next message starts a new session and receives a bounded handoff.`
}

type WorkspaceComposerProps = {
  readonly onOpenFile?: ((path: string) => void) | undefined
  readonly task: Task
  readonly conversationId: ConversationId
  readonly allowInitialCheckoutChoice?: boolean | undefined
  /** Coach & Skills chat: hides folder-bound controls, side chats and delegations. */
  readonly coach?: boolean | undefined
  readonly onSideChatCreated?: ((id: string) => void) | undefined
  /** A side chat's own composer: it shares the parent's checkout, starts no side chat and takes no focus. */
  readonly embedded?: boolean | undefined
}

/** Pinned prompt controls for one Conversation; execution ownership remains with the application. */
export function WorkspaceComposer(props: WorkspaceComposerProps): React.JSX.Element {
  return (
    <WorkspaceComposerContent
      key={JSON.stringify([props.task.projectId, props.task.id, props.conversationId])}
      {...props}
    />
  )
}

function WorkspaceComposerContent({
  task,
  conversationId,
  allowInitialCheckoutChoice = false,
  onSideChatCreated,
  onOpenFile,
  embedded = false,
  coach,
}: WorkspaceComposerProps) {
  const { draft, setDraft, preferences, setPreferences } = useWorkspaceDraft(conversationId)
  const { accessMode: defaultAccessMode } = useWorkspaceAgentPreferences()
  const attachments = usePromptAttachments(conversationId)
  const reviewComments = useReviewComments(conversationId)
  const agentPickerRef = useRef<AgentPickerControl>(null)
  const agentSelection = useComposerAgentSelection(setPreferences)
  const selectedConnectionId = agentSelection.connectionId
  const initialCheckout = useInitialCheckoutChoice()
  const createdCheckout = initialCheckout.createdCheckout
  const checkoutMode = initialCheckout.mode
  const draftRef = useComposerDraftRef(draft)
  const commandIdFor = useCommandIds()
  const pendingStarts = usePendingStart()
  const submission = useConversationSubmission({
    conversationId,
    draftRef,
    setDraft,
    attachments,
    reviewComments,
    pendingStarts,
  })
  const { intent, error, setError, startRun } = submission

  const project = useWorkspaceProject({ projectId: task.projectId })
  const snapshot = useWorkspaceTaskSnapshot(snapshotRequest(task.id))
  const conversationHistory = usePromptHistory(task.id, conversationId)
  const sessions = useWorkspaceNativeAgentSessions({ taskId: task.id, options: { limit: 50 } })
  const followUps = useWorkspaceQueuedFollowUps({ conversationId, options: { limit: 50 } })
  const connections = useWorkspaceConnections()
  const createSideChat = useCreateSideChat()
  const deleteSideChat = useDeleteSideChat()
  const interrupt = useInterruptRun()
  const cancelFollowUp = useCancelQueuedFollowUp()
  const promoteFollowUp = usePromoteQueuedFollowUp()
  const savedSubmission = pendingStarts.submissions[conversationId] ?? null
  const savedStart = pendingStarts.store.records[conversationId]
  // A start an earlier window could not confirm is resent once with its original command id, so a Run the
  // application already admitted is not started twice.
  useUncertainStartRecovery(conversationId, record => {
    const captured = pendingStarts.capture(record)
    if (captured.error) return
    startRun
      .execute(record.command)
      .then(() => {
        attachments.clearCaptured(record.command.attachments ?? [])
        reviewComments.clearCaptured(reviewCommentsIncludedInPrompt(record.command.prompt, reviewComments.items))
      })
      .catch(() => {})
  })
  // Same page the request drawer reads, so the composer knows what the agent waits for without another read.
  const pendingRequests = useWorkspacePendingRequests(firstPendingRequest(task.id))

  const checkoutChoices = useMemo(() => {
    if (!project.data) return []
    const choices = [project.data.mainCheckout, ...project.data.otherCheckouts].filter(checkout => !checkout.archivedAt)
    if (createdCheckout && !choices.some(checkout => checkout.id === createdCheckout.id)) choices.push(createdCheckout)
    return choices
  }, [project.data, createdCheckout])
  // A "No project" chat starts from the scratch root but runs in a folder of its own that the server picked,
  // so its newest Run, not the saved preference or the Project's checkout list, names where it works.
  const boundScratchCheckoutId = project.data?.project.isScratch
    ? latestConversationCheckoutId(snapshot.data?.runs ?? [], snapshot.data?.runContexts ?? [], conversationId)
    : undefined
  const availableCheckoutIds = useMemo(() => {
    const ids = new Set(checkoutChoices.map(checkout => checkout.id))
    if (boundScratchCheckoutId) ids.add(boundScratchCheckoutId)
    return ids
  }, [checkoutChoices, boundScratchCheckoutId])
  const sessionChoices = useMemo(() => sessions.data?.items ?? [], [sessions.data])
  // The checkout is fixed when the chat starts; only its branch can change afterwards.
  const preferredCheckout =
    checkoutChoices.find(checkout => checkout.id === (createdCheckout?.id ?? preferences?.checkoutId)) ??
    checkoutChoices[0]
  const detectedConnectionIds = useMemo(
    () => new Set(connections.data?.items.map(item => item.connectionId) ?? []),
    [connections.data],
  )
  const preferredConnectionId = detectedConnectionIds.has(selectedConnectionId || preferences?.connectionId || '')
    ? selectedConnectionId || preferences?.connectionId || ''
    : ''
  const continuation = boundConversationSession(
    snapshot.data?.runs ?? [],
    sessionChoices,
    conversationId,
    boundScratchCheckoutId ?? preferredCheckout?.id ?? '',
    detectedConnectionIds,
  )
  const handoffTarget = connectionHandoffTarget(continuation, preferredConnectionId)
  // A fresh session asked for while `resumeSessionId` was current is spent once a newer session runs in this
  // Conversation. Until the snapshot arrives that is unknown, so the request is not announced yet.
  const freshFromSessionId = preferences?.resumeSessionId
  const runConversationIds = new Map(
    (snapshot.data?.runContexts ?? []).map(context => [context.runId, context.conversationId] as const),
  )
  const latestSessionId = [...(snapshot.data?.runs ?? [])]
    .filter(run => runConversationIds.get(run.id) === conversationId && run.sessionId)
    .sort((left, right) => right.submittedAt.localeCompare(left.submittedAt))[0]?.sessionId
  const freshRequestSpent = Boolean(
    freshFromSessionId && (snapshot.data === null || (latestSessionId && latestSessionId !== freshFromSessionId)),
  )
  const freshSessionRequested =
    (preferences?.resumeNativeContext === false && !freshRequestSpent) || handoffTarget !== null
  const freshSessionNotice = freshSessionRequested
  // A started chat continues its agent session and stays with that agent.
  const resumeMode = continuation !== null && !freshSessionRequested
  const selectedSession = resumeMode ? continuation : null
  const checkoutId =
    (resumeMode && selectedSession?.checkoutId) || boundScratchCheckoutId || preferredCheckout?.id || ''
  const activeCheckout = checkoutChoices.find(checkout => checkout.id === checkoutId) ?? null
  const branchRequest = useMemo(
    () =>
      !coach &&
      activeCheckout &&
      activeCheckout.kind !== 'directory' &&
      project.data &&
      (!project.data.project.isScratch || allowInitialCheckoutChoice)
        ? { projectId: task.projectId, checkoutId: activeCheckout.id }
        : null,
    [activeCheckout, project.data, task.projectId, allowInitialCheckoutChoice, coach],
  )
  const branches = useWorkspaceBranches(branchRequest)
  const switchBranch = useSwitchBranch()
  const [branchError, setBranchError] = useState<string | null>(null)
  const connectionId = (resumeMode && selectedSession?.connectionId) || preferredConnectionId
  const selectedConnection = connections.data?.items.find(item => item.connectionId === connectionId) ?? null
  const lastChoice = conversationAgentChoice({
    runs: snapshot.data?.runs ?? [],
    contexts: snapshot.data?.runContexts ?? [],
    conversationId,
    connectionId,
  })
  const chosenModelId = agentSelection.modelId ?? preferences?.modelId ?? lastChoice.modelId
  const chosenModeId = agentSelection.modeId ?? preferences?.modeId ?? lastChoice.modeId
  const connectionInspection = useSelectedConnectionInspection(connectionId || null)
  const inspection = connectionInspection.data?.connectionId === connectionId ? connectionInspection.data : null
  const observedSession = useMemo(() => {
    if (resumeMode && selectedSession) return selectedSession
    const byId = new Map(sessionChoices.map(session => [session.id, session]))
    return [...(snapshot.data?.runs ?? [])]
      .sort((a, b) => b.submittedAt.localeCompare(a.submittedAt))
      .map(run => (run.sessionId ? byId.get(run.sessionId) : undefined))
      .find(
        session =>
          session?.conversationId === conversationId &&
          session.connectionId === connectionId &&
          session.checkoutId === checkoutId &&
          session.capabilities,
      )
  }, [sessionChoices, snapshot.data, resumeMode, selectedSession, conversationId, connectionId, checkoutId])
  const inspected = useMemo(
    () =>
      inspection && observedSession?.capabilities
        ? {
            ...inspection,
            capabilities: {
              ...inspection.capabilities,
              models: observedSession.capabilities.models.length
                ? { state: 'session-scoped' as const, items: observedSession.capabilities.models }
                : inspection.capabilities.models,
              modes: observedSession.capabilities.modes.length
                ? { state: 'session-scoped' as const, items: observedSession.capabilities.modes }
                : inspection.capabilities.modes,
              configOptions: observedSession.capabilities.configOptions ?? inspection.capabilities.configOptions,
            },
          }
        : inspection,
    [inspection, observedSession],
  )
  // The picker resolves the same choice from the same input, so what is submitted is what it shows.
  const { resolved: agentChoice } = useAgentChoice({
    connections: connections.data?.items ?? [],
    connectionId,
    modelId: chosenModelId,
    modeId: chosenModeId,
    inspection: inspected,
  })
  const modelId = agentChoice.modelId
  const modeId = agentChoice.modeId
  const declaredConfigOptions = inspected?.capabilities.configOptions ?? []
  const configOptions = configOptionsForModel(
    declaredConfigOptions,
    inspected?.capabilities.models.items.find(model => model.id === modelId),
  )
  const configValues = preferences?.configValues ?? {}
  const submittedConfigValues = configValuesForOptions(configOptions, configValues)
  const validatedSession =
    selectedSession && sessions.data && !sessions.data.truncated && sessions.data.nextAfterId === null
      ? validateResumeSelection(
          {
            taskId: task.id,
            conversationId,
            checkoutId: selectedSession.checkoutId,
            driverId: selectedSession.driverId,
            connectionId: selectedSession.connectionId,
            nativeSessionId: selectedSession.nativeSessionId,
            generation: selectedSession.generation,
          },
          sessionChoices,
          availableCheckoutIds,
        )
      : null
  const runContexts = snapshot.data?.runContexts ?? []
  const contextComplete = Boolean(
    snapshot.data &&
    !snapshot.data.runCoverage?.truncated &&
    snapshot.data.runCoverage?.returned === runContexts.length,
  )
  const runs = snapshot.data ? currentConversationRuns(snapshot.data.runs, runContexts, conversationId) : []
  const latestGoal = [...runs].sort((left, right) => right.submittedAt.localeCompare(left.submittedAt))[0]?.goal ?? null
  const promptHistory = useMemo(
    () =>
      [...(conversationHistory.data?.items ?? [])]
        .reverse()
        .flatMap(item => (item.userMessage ? [item.userMessage.content] : [])),
    [conversationHistory.data],
  )
  const choosingInitialCheckout = allowInitialCheckoutChoice && contextComplete && runs.length === 0 && !resumeMode
  let shownCheckoutMode: CheckoutMode = activeCheckout?.kind === 'worktree' ? 'worktree' : 'local'
  if (choosingInitialCheckout) shownCheckoutMode = checkoutMode
  const initialChoice = activeCheckout
    ? {
        mode: checkoutMode,
        checkout: activeCheckout,
        baseBranch: initialCheckout.baseBranch ?? branches.data?.current ?? null,
        branches: branches.data,
      }
    : null
  const checkoutError = choosingInitialCheckout && initialChoice ? initialWorktreeError(initialChoice) : null
  const activeRun = runs.find(isRunActive) ?? null
  const activeRunContext = activeRun ? (runContexts.find(context => context.runId === activeRun.id) ?? null) : null
  // Stop and steer read the running agent's shared inspection, which is warm from startup.
  const runConnection = useWorkspaceConnectionCatalog(activeRunContext?.connectionId ?? '').inspection
  const unresolvedRun = latestUnresolvedRun(runs)
  const queueExhaustive = Boolean(
    followUps.data && !followUps.data.truncated && followUps.data.nextAfterPosition === null,
  )
  const capabilities = inspected?.capabilities
  const access = resolveAccessMode(preferences?.accessMode ?? defaultAccessMode, inspected?.accessModes)
  const changeAccessMode = (mode: AgentAccessMode) => setPreferences({ accessMode: mode })
  const selectedModelLabel = modelId
    ? (inspected?.capabilities.models.items.find(model => model.id === modelId)?.label ?? modelId)
    : 'Default model'
  const submitSupport = resumeMode ? capabilities?.loadSession : capabilities?.openSession
  const submitAvailable = Boolean(
    selectedConnection &&
    inspected &&
    inspected.driverId === selectedConnection.driverId &&
    submitSupport?.support === 'supported' &&
    capabilities?.submit.support === 'supported',
  )
  const attachmentBlocked = attachments.items.some(item =>
    item.mediaType.startsWith('image/') ? !capabilities?.promptContent?.images : !capabilities?.promptContent?.files,
  )
  const busy = activeRun !== null
  const pendingStart = pendingStarts.store.records[conversationId] ?? null
  const hasQueuedFollowUps = (followUps.data?.items.length ?? 0) > 0
  const canSwitchConnection = canSwitchAgentConnection({
    busy,
    queueExhaustive,
    queuedCount: followUps.data?.items.length ?? 0,
    pendingStart: Boolean(pendingStart),
    submissionPending: Boolean(intent),
  })
  const agentPickerDisabled = !canOpenAgentPicker({
    queueExhaustive,
    pendingStart: Boolean(pendingStart),
    submissionPending: Boolean(intent),
    handoffPendingRun: busy && handoffTarget !== null,
  })
  let lockedConnectionId: string | undefined
  if (busy) lockedConnectionId = activeRunContext?.connectionId ?? selectedSession?.connectionId ?? connectionId
  else if (hasQueuedFollowUps) lockedConnectionId = connectionId || followUps.data?.items[0]?.connectionId
  let freshSessionMessage = ''
  if (handoffTarget) {
    const currentAgent =
      connections.data?.items.find(item => item.connectionId === handoffTarget.connectionId)?.label ??
      'the current agent'
    freshSessionMessage = pendingAgentHandoffMessage(
      currentAgent,
      selectedConnection?.label ?? connectionId,
      selectedModelLabel,
    )
  } else if (busy) {
    freshSessionMessage =
      'After this Run ends, the next message starts a fresh agent session. Earlier messages remain in this Conversation.'
  } else {
    freshSessionMessage = 'The next message starts a fresh agent session. Earlier messages remain in this Conversation.'
  }
  const requestedConnectionId =
    resumeMode && selectedSession
      ? selectedSession.connectionId
      : selectedConnectionId || preferences?.connectionId || ''
  const targetError = targetSelectionError({
    connectionId: requestedConnectionId,
    detectedConnectionIds,
    inspected: inspected ? { canSubmit: submitAvailable } : null,
  })
  const blocked = !contextComplete || Boolean(pendingStart) || Boolean(pendingStarts.store.error)
  const actionStateReady =
    snapshot.data !== null &&
    project.data !== null &&
    connections.data !== null &&
    sessions.data !== null &&
    followUps.data !== null &&
    !snapshot.error &&
    !project.error &&
    !connections.error &&
    !sessions.error &&
    !followUps.error
  let submissionHint = ''
  if (targetError) submissionHint = targetError
  else if (!selectedConnection) submissionHint = 'Choose an agent below to continue.'
  else if (inspected && resumeMode && !validatedSession)
    submissionHint = "This chat's agent session could not be confirmed. Start a new chat to continue."
  else if (inspected && !submitAvailable) submissionHint = 'The selected agent cannot continue this chat.'

  const sendIntent = submission.send
  const preparingCheckout = initialCheckout.preparing
  const promptCommands = observedSession?.capabilities?.commands ?? []

  const openSideChat = (prompt: string, rawDraft: string) => {
    setError(null)
    startSideChat(
      {
        parentTaskId: task.id,
        parentConversationId: conversationId,
        prompt,
        agent: {
          connection: selectedConnection,
          canStart:
            inspected?.capabilities.openSession.support === 'supported' &&
            inspected.capabilities.submit.support === 'supported',
          modelId,
          modeId,
          accessMode: access.mode,
          configValues: submittedConfigValues,
        },
      },
      {
        create: createSideChat.create,
        remove: deleteSideChat.remove,
        capture: pendingStarts.capture,
        discard: pendingStarts.discard,
        startRun: startRun.execute,
      },
    )
      .then(binding => {
        if (!binding) return
        if (canClearCapturedDraft(draftRef.current, rawDraft)) {
          draftRef.current = ''
          setDraft('')
          attachments.clearCaptured(attachments.items)
        }
        onSideChatCreated?.(binding.id)
      })
      .catch((cause: unknown) => setError(errorMessage(cause, 'Could not open a side chat.')))
  }

  const startWith = (startCheckoutId: WorkspaceCheckoutId, prompt: string) => {
    if (!selectedConnection) return
    const command: WorkspaceRequest<'workspace:startRun'> = {
      commandId: crypto.randomUUID(),
      taskId: task.id,
      conversationId,
      checkoutId: startCheckoutId,
      generation: validatedSession?.generation ?? 1,
      driverId: validatedSession?.driverId ?? selectedConnection.driverId,
      connectionId: validatedSession?.connectionId ?? selectedConnection.connectionId,
      prompt,
      attachments: [...attachments.items],
      modelId: modelId || null,
      modeId: modeId || null,
      accessMode: access.mode,
      ...(Object.keys(submittedConfigValues).length > 0 ? { configValues: submittedConfigValues } : {}),
      nativeSessionId: validatedSession?.nativeSessionId ?? null,
      retryOfRunId: null,
    }
    void sendIntent({ kind: 'start', command, prompt, draftValue: draft })
  }

  const submit = () => {
    const promptCommand = parseWorkspacePromptCommand(draft, promptCommands)
    const goalControl = activeGoalControl(promptCommand)
    if (promptCommand?.kind === 'model') {
      if (agentPickerDisabled) {
        if (busy && handoffTarget) setError('Wait until the active Run ends before switching connections.')
        else if (pendingStart || intent) setError('Wait until the pending message is confirmed before changing agents.')
        else if (followUps.error) setError('The follow-up queue could not be confirmed before changing agents.')
        else setError('Wait until the complete follow-up queue is available before changing agents.')
        return
      }
      draftRef.current = ''
      setDraft('')
      agentPickerRef.current?.open(promptCommand.query)
      return
    }
    if (promptCommand?.kind === 'clear') {
      if (blocked || pendingStart || pendingStarts.store.error || intent) return
      if (!queueExhaustive) {
        setError('Wait until the complete follow-up queue is available before starting a fresh agent session.')
        return
      }
      if (followUps.data?.items.length) {
        setError('Send or remove queued messages before starting a fresh agent session.')
        return
      }
      if (!continuation) {
        setError('This Conversation already starts with a fresh agent session.')
        return
      }
      setError(null)
      setPreferences({ resumeNativeContext: false, resumeSessionId: continuation.nativeSessionId })
      draftRef.current = ''
      setDraft('')
      attachments.clearCaptured(attachments.items)
      return
    }
    if (goalControl && promptCommand?.kind === 'native') {
      if (
        !actionStateReady ||
        blocked ||
        pendingStart ||
        pendingStarts.store.error ||
        intent ||
        !activeRun ||
        !activeRunContext ||
        runConnection?.connectionId !== activeRunContext.connectionId ||
        runConnection.driverId !== activeRunContext.driverId ||
        runConnection.capabilities.steer.support !== 'supported'
      ) {
        setError('The active agent goal cannot be controlled until this Run is confirmed and its connection is ready.')
        return
      }
      const command: WorkspaceCommandInput<'workspace:steer'> = {
        commandId: crypto.randomUUID(),
        runId: activeRun.id,
        generation: activeRun.generation,
        ...(activeRun.nativeTurnId ? { expectedNativeTurnId: activeRun.nativeTurnId } : {}),
        message: promptCommand.prompt,
        attachments: [],
      }
      void sendIntent({ kind: 'steer', command, prompt: promptCommand.prompt, draftValue: draft })
      return
    }
    if (!coach && (promptCommand?.kind === 'side' || promptCommand?.kind === 'btw')) {
      if (!actionStateReady || blocked || pendingStart || pendingStarts.store.error || intent) return
      const block = sideChatCommandBlock({
        embedded,
        attachmentCount: attachments.items.length + reviewComments.items.length,
      })
      if (block) {
        setError(block.reason)
        return
      }
      openSideChat(promptCommand.prompt, draft)
      return
    }
    const prompt = promptWithReviewComments(promptWithAttachments(draft, attachments.items), reviewComments.items)
    if (
      !prompt ||
      attachmentBlocked ||
      !actionStateReady ||
      blocked ||
      pendingStart ||
      pendingStarts.store.error ||
      intent ||
      checkoutError ||
      initialCheckout.isPreparing()
    )
      return
    if (busy) {
      if (freshSessionRequested || !queueExhaustive || !checkoutId || !selectedConnection) return
      const command: WorkspaceCommandInput<'workspace:enqueueFollowUp'> = {
        commandId: crypto.randomUUID(),
        taskId: task.id,
        conversationId,
        checkoutId,
        generation: validatedSession?.generation ?? activeRun?.generation ?? 1,
        nativeSessionId: validatedSession?.nativeSessionId ?? null,
        prompt,
        attachments: [...attachments.items],
        driverId: selectedConnection.driverId,
        connectionId,
        modelId: modelId || null,
        modeId: modeId || null,
        accessMode: access.mode,
        ...(Object.keys(submittedConfigValues).length > 0 ? { configValues: submittedConfigValues } : {}),
      }
      void sendIntent({ kind: 'enqueue', command, prompt, draftValue: draft })
      return
    }
    if (targetError) {
      setError(targetError)
      return
    }
    if (!submitAvailable || !checkoutId || !selectedConnection) return
    if (resumeMode && !validatedSession) return
    if (choosingInitialCheckout && initialChoice?.mode === 'worktree') {
      setError(null)
      initialCheckout.prepare(initialChoice)?.then(
        checkout => {
          setPreferences({ checkoutId: checkout.id })
          startWith(checkout.id, prompt)
        },
        (cause: unknown) => setError(errorMessage(cause, 'Could not create a worktree.')),
      )
      return
    }
    startWith(checkoutId, prompt)
  }

  const retryPendingStart = () => {
    if (!pendingStart || pendingStart.state !== 'uncertain' || intent) return
    void sendIntent({
      kind: 'start',
      command: pendingStart.command,
      prompt: pendingStart.command.prompt,
      draftValue: pendingStart.rawDraft,
    })
  }

  const stopRun = () => {
    if (!activeRun || !contextComplete) return
    setError(null)
    interrupt
      .execute({ runId: activeRun.id, commandId: commandIdFor(`interrupt:${activeRun.id}`) })
      .catch((cause: unknown) => setError(errorMessage(cause, 'Could not request Run interruption.')))
  }
  const stopSupported = Boolean(
    activeRunContext &&
    runConnection?.connectionId === activeRunContext.connectionId &&
    runConnection.driverId === activeRunContext.driverId &&
    runConnection.capabilities.interrupt.support === 'supported',
  )
  const steerAvailable = Boolean(
    activeRun?.nativeTurnId &&
    activeRunContext &&
    runConnection?.connectionId === activeRunContext.connectionId &&
    runConnection.driverId === activeRunContext.driverId &&
    runConnection.capabilities.steer.support === 'supported',
  )
  const awaiting: ComposerAwaiting =
    activeRun?.status === 'awaitingInput'
      ? (pendingRequests.data?.items
          .filter(item => item.runId === activeRun.id && item.request.generation === activeRun.generation)
          .sort((a, b) => a.sequence - b.sequence)[0]?.request.kind ?? null)
      : null
  const hasContent = Boolean(
    promptWithReviewComments(promptWithAttachments(draft, attachments.items), reviewComments.items),
  )
  const canStop = Boolean(activeRun && stopSupported)
  const stopPrimary = isStopPrimary({ busy, canStop, hasContent })
  const steer = () => {
    if (
      !activeRun?.nativeTurnId ||
      !steerAvailable ||
      blocked ||
      intent ||
      attachmentBlocked ||
      !promptWithReviewComments(promptWithAttachments(draft, attachments.items), reviewComments.items)
    )
      return
    const prompt = promptWithReviewComments(promptWithAttachments(draft, attachments.items), reviewComments.items)
    void sendIntent({
      kind: 'steer',
      prompt,
      draftValue: draft,
      command: {
        commandId: crypto.randomUUID(),
        runId: activeRun.id,
        generation: activeRun.generation,
        expectedNativeTurnId: activeRun.nativeTurnId,
        message: prompt,
        attachments: [...attachments.items],
      },
    })
  }

  const cancelQueued = (commandId: string) => {
    cancelFollowUp
      .execute({ conversationId, targetCommandId: commandId, commandId: commandIdFor(`cancel:${commandId}`) })
      .catch((cause: unknown) => setError(errorMessage(cause, 'Could not cancel the queued prompt.')))
  }

  const pausedQueueHead = pausedFollowUpHead(followUps.data?.items ?? [])
  /** The resume selection a queued follow-up runs with, or null when it cannot run now. */
  const queuedDispatch = (item: QueuedFollowUp) => {
    const queuedCheckoutId = item.checkoutId ?? (checkoutId ? checkoutId : null)
    const queuedDriverId = item.driverId ?? selectedSession?.driverId ?? selectedConnection?.driverId
    const queuedConnectionId = item.connectionId ?? selectedSession?.connectionId ?? connectionId
    if (!queuedCheckoutId || !queuedDriverId || !queuedConnectionId) return null
    const queuedSession = item.nativeSessionId
      ? validateResumeSelection(
          {
            taskId: task.id,
            conversationId,
            checkoutId: queuedCheckoutId,
            driverId: queuedDriverId,
            connectionId: queuedConnectionId,
            nativeSessionId: item.nativeSessionId,
            generation: item.generation ?? 1,
          },
          sessionChoices,
          availableCheckoutIds,
        )
      : null
    if (item.nativeSessionId && !queuedSession) return null
    return { queuedCheckoutId, queuedDriverId, queuedConnectionId, queuedSession }
  }
  const canResumeQueued = (item: QueuedFollowUp) =>
    !busy && !blocked && !intent && !promoteFollowUp.pending && queuedDispatch(item) !== null
  const dispatchQueued = (item: QueuedFollowUp) => {
    if (item !== pausedQueueHead || busy || blocked || intent) return
    const target = queuedDispatch(item)
    if (!target) return
    const { queuedCheckoutId, queuedDriverId, queuedConnectionId } = target
    const queuedSession =
      target.queuedSession ??
      (!item.nativeSessionId &&
      validatedSession &&
      validatedSession.checkoutId === queuedCheckoutId &&
      validatedSession.driverId === queuedDriverId &&
      validatedSession.connectionId === queuedConnectionId
        ? validatedSession
        : null)
    const command: WorkspaceCommandInput<'workspace:promoteQueuedFollowUp'> = {
      commandId: commandIdFor(`promote:${item.commandId}`),
      taskId: task.id,
      conversationId,
      checkoutId: queuedCheckoutId,
      generation: item.generation ?? queuedSession?.generation ?? 1,
      driverId: queuedDriverId,
      connectionId: queuedConnectionId,
      prompt: item.prompt,
      attachments: item.attachments ?? [],
      modelId: item.modelId ?? null,
      modeId: item.modeId ?? null,
      ...(item.configValues ? { configValues: item.configValues } : {}),
      ...(item.accessMode ? { accessMode: item.accessMode } : {}),
      nativeSessionId: item.nativeSessionId ?? queuedSession?.nativeSessionId ?? null,
      retryOfRunId: null,
    }
    promoteFollowUp
      .execute(command)
      .catch((cause: unknown) =>
        setError(errorMessage(cause, 'Dispatch outcome is unresolved. Refresh the Task snapshot before retrying.')),
      )
  }

  const dispatchPrompt = (alternate: boolean) => {
    if (resolveComposerDispatch({ busy, canSteer: steerAvailable, alternate }) === 'steer') steer()
    else submit()
  }

  const keyDown = (event: globalThis.KeyboardEvent) => {
    if (event.key === 'Enter' && (event.metaKey || event.ctrlKey) && !event.shiftKey && !event.isComposing) {
      event.preventDefault()
      dispatchPrompt(true)
      return
    }
    if (!shouldSubmitComposerKey({ key: event.key, shiftKey: event.shiftKey, isComposing: event.isComposing })) return
    event.preventDefault()
    submit()
  }

  const conversationKey = String(conversationId)
  useErrorToast(`workspace:composer:${conversationKey}:branch`, "Couldn't switch branch", branchError)
  const queuedPrompts = visibleQueuedFollowUps(followUps.data?.items ?? [])
  // A plain folder has no branches or worktrees to choose; a chat without a folder has no checkout strip at all.
  const showCheckoutStrip = Boolean(
    !coach &&
    !embedded &&
    activeCheckout &&
    activeCheckout.kind !== 'directory' &&
    project.data &&
    (!project.data.project.isScratch || choosingInitialCheckout),
  )
  const sendDisabled =
    !hasContent ||
    attachmentBlocked ||
    !actionStateReady ||
    blocked ||
    Boolean(pendingStart) ||
    Boolean(pendingStarts.store.error) ||
    Boolean(intent) ||
    Boolean(checkoutError) ||
    preparingCheckout ||
    (busy
      ? freshSessionRequested || (!queueExhaustive && (!steerAvailable || submission.steerPending))
      : !submitAvailable || (resumeMode && !validatedSession))
  const selectBranch = (branch: string) => {
    setBranchError(null)
    if (choosingInitialCheckout && checkoutMode === 'worktree') {
      initialCheckout.setBaseBranch(branch)
      return
    }
    if (!activeCheckout) return
    switchBranch
      .execute({ projectId: task.projectId, checkoutId: activeCheckout.id, branch })
      .catch((cause: unknown) => setBranchError(errorMessage(cause, 'Could not switch branches.')))
  }
  const changeConnection = (id: string) => {
    if (!canSwitchConnection || (lockedConnectionId && id !== lockedConnectionId)) return
    const unavailable = targetSelectionError({ connectionId: id, detectedConnectionIds, inspected: null })
    if (unavailable) {
      setError(unavailable)
      return
    }
    agentSelection.chooseConnection(id, checkoutId, continuation)
  }
  const keepCurrent = () => {
    if (handoffTarget) agentSelection.keepConnection(handoffTarget.connectionId, checkoutId)
    else setPreferences({ resumeNativeContext: true, resumeSessionId: '' })
  }

  return (
    <section
      className="bg-background shrink-0 ps-4 pe-[calc(1rem+var(--chat-lane-inset-end,0px))] pt-2 pb-3"
      aria-label="Conversation composer"
    >
      <div className="max-w-chat mx-auto w-full">
        <ComposerNotices>
          {pendingStarts.store.error && (
            <p className="mb-2 text-sm text-amber-700" role="alert">
              {pendingStarts.store.error}
            </p>
          )}
          {savedSubmission?.error && (
            <div className="mb-2 flex items-center gap-2 text-sm" role="alert">
              <p className="text-destructive">{savedSubmission.error}</p>
              {savedStart?.state === 'uncertain' && (
                <Button
                  className="mt-2"
                  type="button"
                  variant="outline"
                  size="sm"
                  disabled={Boolean(intent) || startRun.pending}
                  onClick={retryPendingStart}
                >
                  Retry
                </Button>
              )}
            </div>
          )}
          {unresolvedRun && (
            <details className="mb-2 rounded-md border px-3 py-2 text-sm">
              <summary className="cursor-pointer">Previous attempt needs review</summary>
              <p className="text-muted-foreground mt-2">
                Watchtower could not confirm how this attempt finished. It will not resend the message automatically.
                Review its Run in conversation history before deciding what to send next.
              </p>
            </details>
          )}
          <QueuedPromptList
            prompts={queuedPrompts}
            pausedHead={pausedQueueHead}
            cancelDisabled={cancelFollowUp.pending}
            canResume={canResumeQueued}
            onCancel={cancelQueued}
            onResume={dispatchQueued}
          />
          {followUps.data?.truncated && (
            <p className="mb-2 text-sm text-amber-700" role="status">
              Showing the first {followUps.data.items.length} queued prompts.
            </p>
          )}
          {sessions.data && (sessions.data.truncated || sessions.data.nextAfterId !== null) && (
            <p className="mb-2 text-sm text-amber-700" role="status">
              Native session list is not exhaustive; resume is disabled because all sessions could not be validated.
            </p>
          )}
          {snapshot.data?.runCoverage?.truncated && (
            <p className="mb-2 text-sm text-amber-700" role="status">
              Run history is truncated; controls are disabled until the authoritative snapshot is complete.
            </p>
          )}
          {error && (
            <div className="mb-2 flex items-center gap-2 text-sm" role="alert">
              <span className="text-destructive">{error}</span>
              {intent && intent.kind !== 'start' && (
                <Button type="button" variant="outline" size="sm" onClick={submission.retry}>
                  Retry same command
                </Button>
              )}
            </div>
          )}
          {!actionStateReady && (
            <p className="text-muted-foreground mb-2 text-sm" role="status">
              {snapshot.error ||
                project.error ||
                connections.error ||
                sessions.error ||
                followUps.error ||
                'Loading chat…'}
            </p>
          )}
          {actionStateReady && !contextComplete && (
            <p className="mb-2 text-sm text-amber-700" role="alert">
              Run snapshot is incomplete; sending and Stop are disabled.
            </p>
          )}
          {freshSessionNotice && (
            <FreshSessionNotice message={freshSessionMessage} handoff={handoffTarget !== null} onKeep={keepCurrent} />
          )}
          {latestGoal && <AgentGoalNotice goal={latestGoal} />}
          {submissionHint && !busy && (
            <p className="text-muted-foreground mb-2 text-xs" role="status">
              {submissionHint}
            </p>
          )}
        </ComposerNotices>
        {!coach && <ComposerDelegationStrip taskId={task.id} projectId={task.projectId} />}
        <WorkspaceRequests taskId={task.id} conversationId={conversationId} />
        <ComposerRoot
          scope={{ projectId: task.projectId, taskId: task.id, conversationId, checkoutId, connectionId }}
          value={draft}
          onChange={value => {
            draftRef.current = value
            setDraft(value)
          }}
          onKeyDown={keyDown}
          maxLength={WORKSPACE_DRAFT_MAX_LENGTH}
          attachments={attachments}
          mentions={coach ? 'no-files' : 'all'}
          agentPickerRef={agentPickerRef}
          history={promptHistory}
          nativeCommands={promptCommands}
          sideChat={
            coach
              ? undefined
              : { disabledReason: sideChatCommandBlock({ embedded, attachmentCount: 0 })?.reason ?? null }
          }
          reviewOwnerKey={coach ? undefined : conversationId}
          onOpenFile={onOpenFile}
          autoFocus={!embedded}
          placeholder={composerPlaceholder({
            busy,
            awaiting,
            canSteer: steerAvailable,
            hideFileMentions: Boolean(coach),
          })}
        >
          <ComposerInput>
            <ComposerAgentPicker
              connections={connections.data?.items ?? []}
              connectionId={connectionId}
              modelId={chosenModelId}
              modeId={chosenModeId}
              configValues={configValues}
              disabled={agentPickerDisabled}
              inspection={inspected}
              pending={connectionInspection.pending}
              {...(lockedConnectionId ? { lockedConnectionId } : {})}
              access={{ ...access, onChange: changeAccessMode }}
              onConnectionChange={changeConnection}
              onModelChange={id => agentSelection.chooseModel(id, configValues, declaredConfigOptions)}
              onModeChange={agentSelection.chooseMode}
              onConfigValueChange={(id, value) => {
                setPreferences({ configValues: { ...configValues, [id]: value } })
              }}
            />
            {/* The picker's footer always holds permissions; the chip only shows a mode that differs from the default. */}
            {access.mode !== defaultAccessMode && (
              <ComposerPermissionsChip mode={access.mode} options={access.options} onChange={changeAccessMode} />
            )}
            <ComposerActions>
              {canStop && activeRun && (
                <ComposerStopButton
                  primary={stopPrimary}
                  disabled={interrupt.pending || activeRun.status === 'interruptRequested'}
                  onClick={stopRun}
                />
              )}
              {!stopPrimary && (
                <ComposerSendButton
                  busy={busy}
                  canSteer={steerAvailable}
                  disabled={sendDisabled}
                  onClick={event => dispatchPrompt(event.metaKey || event.ctrlKey)}
                />
              )}
            </ComposerActions>
          </ComposerInput>
          {showCheckoutStrip && activeCheckout && (
            <ComposerContextStrip>
              <ComposerCheckoutStrip
                mode={shownCheckoutMode}
                lockedKind={choosingInitialCheckout ? undefined : activeCheckout.kind}
                onModeChange={
                  choosingInitialCheckout
                    ? mode => {
                        initialCheckout.chooseMode(mode)
                        setBranchError(null)
                      }
                    : undefined
                }
                branch={
                  choosingInitialCheckout && checkoutMode === 'worktree'
                    ? (initialChoice?.baseBranch ?? null)
                    : (branches.data?.current ?? null)
                }
                branches={branches.data}
                pending={switchBranch.pending || preparingCheckout}
                // A running agent works on the checked-out branch, so it stays put until the Run ends.
                disabled={busy || switchBranch.pending || preparingCheckout || Boolean(pendingStart) || Boolean(intent)}
                onBranchSelect={selectBranch}
                error={branches.error ?? checkoutError}
              />
            </ComposerContextStrip>
          )}
        </ComposerRoot>
        {attachmentBlocked && <ComposerAttachmentNotice />}
      </div>
    </section>
  )
}
