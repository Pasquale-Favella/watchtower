import { isDirectorCheckRun } from '@watchtower/shared/schemas/director'
import type { AgentAccessMode } from '@watchtower/shared/schemas/execution'
import type { ConversationId, Task, WorkspaceCheckoutId } from '@watchtower/shared/schemas/workspace'
import type { QueuedFollowUp } from '@watchtower/shared/schemas/workspace-store'
import { useRef, useState } from 'react'

import { Button } from '@/renderer/components/ui/button'
import type { WorkspaceRequest } from '@/renderer/features/workspace/lib.js'
import { reportOperation, useErrorToast } from '@/renderer/platform/lib/error-toast.js'
import { remoteData, remoteErrorMessage } from '@/renderer/platform/lib/remote.js'

import {
  useSelectedConnectionInspection,
  useWorkspaceConnectionCatalog,
  useWorkspaceConnections,
} from '../connections/connection-hooks.js'
import { WORKSPACE_DRAFT_MAX_LENGTH } from '../drafts/draft-storage.js'
import { useWorkspaceDraft } from '../drafts/use-workspace-draft.js'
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
import { useWorkspaceAgentPreferences } from '../model-picker/agent-preferences.js'
import { agentPreference, scopedAgentChanges, useAgentScope } from '../model-picker/agent-scope.js'
import { useAgentChoice } from '../model-picker/use-agent-choice.js'
import { canClearCapturedDraft } from '../pending-start/pending-start-state.js'
import { usePendingStart, useUncertainStartRecovery } from '../pending-start/use-pending-start.js'
import { usePromptAttachments } from '../prompt/prompt-context-hooks.js'
import { usePromptHistory } from '../prompt/use-prompt-history.js'
import { firstPendingRequest } from '../requests/request-drawer-state.js'
import { WorkspaceRequests } from '../requests/WorkspaceRequests.js'
import { reviewCommentsIncludedInPrompt } from '../review/review-comments.js'
import { useReviewComments } from '../review/use-review-comments.js'
import { useCreateSideChat, useDeleteSideChat } from '../side-chat/hooks.js'
import { sideChatCommandBlock } from '../side-chat/status.js'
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
import { resolveComposerDispatch, shouldSubmitComposerKey, targetSelectionError } from './composer-state.js'
import {
  composerControls,
  composerInspection,
  composerTarget,
  enqueueFollowUpCommand,
  promoteQueuedCommand,
  queuedDispatchTarget,
  resolveComposerSubmit,
  startRunCommand,
  steerCommand,
} from './composer-view.js'
import { AgentGoalNotice, FreshSessionNotice, QueuedPromptList } from './ConversationNotices.js'
import { startSideChat } from './side-chat-start.js'
import { useCommandIds } from './use-command-ids.js'
import { useComposerAgentSelection } from './use-composer-agent-selection.js'
import { useComposerDraftRef } from './use-composer-draft-ref.js'
import { useConversationSubmission } from './use-conversation-submission.js'
import { useInitialCheckoutChoice } from './use-initial-checkout-choice.js'

const snapshotRequest = (taskId: Task['id']): WorkspaceRequest<'workspace:readTaskSnapshot'> => ({
  taskId,
  runLimit: 100,
})

type WorkspaceComposerProps = {
  readonly onOpenFile?: ((path: string) => void) | undefined
  readonly task: Task
  readonly conversationId: ConversationId
  readonly allowInitialCheckoutChoice?: boolean | undefined
  /** Hides folder-bound controls, side chats and delegations. */
  readonly coach?: boolean | undefined
  readonly placeholder?: string | undefined
  readonly onSideChatCreated?: ((id: string) => void) | undefined
  /** A side chat's composer: it shares the parent's checkout, starts no side chat and takes no focus. */
  readonly embedded?: boolean | undefined
}

/** The application, not this component, owns execution. */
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
  placeholder,
}: WorkspaceComposerProps) {
  const isCoach = Boolean(coach)
  const scope = { taskId: task.id, conversationId }
  const { draft, setDraft, preferences: savedPreferences, setPreferences } = useWorkspaceDraft(conversationId)
  const agentScope = useAgentScope()
  const connections = useWorkspaceConnections()
  const connectionsData = remoteData(connections)
  const preferences = agentScope?.agent
    ? { ...savedPreferences, updatedAt: savedPreferences?.updatedAt ?? 0, ...agentPreference(agentScope.agent) }
    : savedPreferences
  const { accessMode: defaultAccessMode } = useWorkspaceAgentPreferences()
  const attachments = usePromptAttachments(conversationId)
  const reviewComments = useReviewComments(conversationId)
  const agentPickerRef = useRef<AgentPickerControl>(null)
  const agentSelection = useComposerAgentSelection(setPreferences)
  const initialCheckout = useInitialCheckoutChoice()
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
  const sendIntent = submission.send

  const project = useWorkspaceProject({ projectId: task.projectId })
  const snapshot = useWorkspaceTaskSnapshot(snapshotRequest(task.id))
  const snapshotData = remoteData(snapshot)
  const conversationHistory = usePromptHistory(task.id, conversationId)
  const sessions = useWorkspaceNativeAgentSessions({ taskId: task.id, options: { limit: 50 } })
  const sessionsData = remoteData(sessions)
  const followUps = useWorkspaceQueuedFollowUps({ conversationId, options: { limit: 50 } })
  const followUpsData = remoteData(followUps)
  const createSideChat = useCreateSideChat()
  const deleteSideChat = useDeleteSideChat()
  const interrupt = useInterruptRun()
  const cancelFollowUp = useCancelQueuedFollowUp()
  const promoteFollowUp = usePromoteQueuedFollowUp()
  const switchBranch = useSwitchBranch()
  const [branchError, setBranchError] = useState<string | null>(null)
  const savedSubmission = pendingStarts.submissions[conversationId] ?? null
  const pendingStart = pendingStarts.store.records[conversationId] ?? null
  // Resent once with its original command id, so a Run the application already admitted is not started twice.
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
  // The same page the request drawer reads, so this adds no read.
  const pendingRequests = useWorkspacePendingRequests(firstPendingRequest(task.id))

  const target = composerTarget({
    projectId: task.projectId,
    conversationId,
    coach: isCoach,
    allowInitialCheckoutChoice,
    project: remoteData(project),
    snapshot: snapshotData,
    sessions: sessionsData,
    connections: connectionsData?.items ?? null,
    preferences,
    createdCheckout: initialCheckout.createdCheckout,
    // A scoped agent can also change outside this composer, so the local copy of a pick must not win.
    picked: agentScope
      ? { connectionId: '', modelId: null, modeId: null }
      : {
          connectionId: agentSelection.connectionId,
          modelId: agentSelection.modelId,
          modeId: agentSelection.modeId,
        },
  })
  const { activeRun, activeCheckout, checkoutId, connectionId, handoffTarget } = target
  const branches = useWorkspaceBranches(target.branchRequest)
  const branchesData = remoteData(branches)
  const connectionInspection = useSelectedConnectionInspection(connectionId || null)
  // Stop and steer read the running agent's shared inspection, which is warm from startup.
  const runConnection = remoteData(
    useWorkspaceConnectionCatalog(target.activeRunContext?.connectionId ?? '').inspection,
  )
  const inspected = composerInspection(
    connectionInspection.inspection && remoteData(connectionInspection.inspection),
    target,
  )
  // The picker resolves the same choice from the same input, so what is submitted is what it shows.
  const { resolved: agentChoice } = useAgentChoice({
    connections: connectionsData?.items ?? [],
    connectionId,
    modelId: target.chosenModelId,
    modeId: target.chosenModeId,
    choiceMade: target.choiceMade,
    ranModelId: target.ranModelId,
    inspection: inspected,
  })
  const controls = composerControls({
    ...scope,
    coach: isCoach,
    embedded,
    allowInitialCheckoutChoice,
    target,
    inspected,
    agentChoice,
    preferences,
    defaultAccessMode,
    connections: connectionsData?.items ?? null,
    draft,
    attachments: attachments.items,
    reviewComments: reviewComments.items,
    sessions: sessionsData,
    followUps: followUpsData,
    branches: branchesData,
    pendingRequests: remoteData(pendingRequests),
    runConnection,
    pendingStart,
    pendingStoreError: pendingStarts.store.error,
    submissionPending: Boolean(intent),
    steerPending: submission.steerPending,
    initialCheckout: {
      mode: initialCheckout.mode,
      baseBranch: initialCheckout.baseBranch,
      preparing: initialCheckout.preparing,
    },
    reads: [snapshot, project, connections, sessions, followUps],
  })
  const { access, busy, initialChoice, choosingInitialCheckout, steerAvailable, stopPrimary } = controls
  const promptHistory = [...(remoteData(conversationHistory)?.items ?? [])]
    .reverse()
    .flatMap(({ event, userMessage }) =>
      userMessage && (userMessage.origin ?? 'user') === 'user' && !isDirectorCheckRun(event.runId)
        ? [userMessage.content]
        : [],
    )
  const changeAccessMode = (mode: AgentAccessMode) => setPreferences({ accessMode: mode })

  const clearDraft = () => {
    draftRef.current = ''
    setDraft('')
  }

  const openSideChat = (prompt: string, rawDraft: string) => {
    setError(null)
    startSideChat(
      {
        parentTaskId: task.id,
        parentConversationId: conversationId,
        prompt,
        agent: {
          connection: target.selectedConnection,
          canStart: controls.canOpenSession,
          modelId: agentChoice.modelId,
          modeId: agentChoice.modeId,
          accessMode: access.mode,
          configValues: controls.submittedConfigValues,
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
          clearDraft()
          attachments.clearCaptured(attachments.items)
        }
        onSideChatCreated?.(binding.id)
      })
      .catch((cause: unknown) => setError(errorMessage(cause, 'Could not open a side chat.')))
  }

  const startWith = (startCheckoutId: WorkspaceCheckoutId, prompt: string) => {
    if (!target.selectedConnection) return
    const command = startRunCommand({
      scope,
      commandId: crypto.randomUUID(),
      checkoutId: startCheckoutId,
      prompt,
      attachments: attachments.items,
      connection: target.selectedConnection,
      controls,
      agentChoice,
    })
    void sendIntent({ kind: 'start', command, prompt, draftValue: draft })
  }

  const submit = () => {
    const action = resolveComposerSubmit({
      draft,
      coach: isCoach,
      embedded,
      attachmentCount: attachments.items.length,
      reviewCommentCount: reviewComments.items.length,
      target,
      controls,
      runConnection,
      pendingStart: Boolean(pendingStart),
      pendingStoreError: pendingStarts.store.error,
      submissionPending: Boolean(intent),
      followUpsError: remoteErrorMessage(followUps),
      queuedCount: followUpsData?.items.length ?? 0,
      preparingCheckout: initialCheckout.isPreparing(),
    })
    switch (action.kind) {
      case 'none':
        return
      case 'error':
        setError(action.message)
        return
      case 'open-agent-picker':
        clearDraft()
        agentPickerRef.current?.open(action.query)
        return
      case 'fresh-session':
        setError(null)
        setPreferences({ resumeNativeContext: false, resumeSessionId: action.nativeSessionId })
        clearDraft()
        attachments.clearCaptured(attachments.items)
        return
      case 'goal': {
        if (!activeRun) return
        const command = steerCommand({
          commandId: crypto.randomUUID(),
          run: activeRun,
          message: action.prompt,
          attachments: [],
        })
        void sendIntent({ kind: 'steer', command, prompt: action.prompt, draftValue: draft })
        return
      }
      case 'side-chat':
        openSideChat(action.prompt, draft)
        return
      case 'enqueue': {
        const command = enqueueFollowUpCommand({
          scope,
          commandId: crypto.randomUUID(),
          prompt: action.prompt,
          attachments: attachments.items,
          target,
          controls,
          agentChoice,
        })
        if (command) void sendIntent({ kind: 'enqueue', command, prompt: action.prompt, draftValue: draft })
        return
      }
      case 'prepare-worktree':
        setError(null)
        initialCheckout.prepare(action.choice)?.then(
          checkout => {
            setPreferences({ checkoutId: checkout.id })
            startWith(checkout.id, action.prompt)
          },
          (cause: unknown) => setError(errorMessage(cause, 'Could not create a worktree.')),
        )
        return
      case 'start':
        startWith(action.checkoutId, action.prompt)
        return
    }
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
    if (!activeRun || !target.contextComplete) return
    void reportOperation(
      `workspace:composer:${conversationId}:stop`,
      "Couldn't stop the Run",
      interrupt.execute({ runId: activeRun.id, commandId: commandIdFor(`interrupt:${activeRun.id}`) }),
      cause => errorMessage(cause, 'Could not request Run interruption.'),
    )
  }

  const steer = () => {
    if (!activeRun?.nativeTurnId || !steerAvailable || controls.blocked || intent || controls.attachmentBlocked) return
    const prompt = controls.prompt
    if (!prompt) return
    const command = steerCommand({
      commandId: crypto.randomUUID(),
      run: activeRun,
      message: prompt,
      attachments: attachments.items,
    })
    void sendIntent({ kind: 'steer', prompt, draftValue: draft, command })
  }

  /** Cancel and resume share it: either one takes the prompt out of the queue. */
  const queuedToastId = (commandId: string) => `workspace:composer:${conversationId}:queued:${commandId}`

  const cancelQueued = (commandId: string) => {
    void reportOperation(
      queuedToastId(commandId),
      "Couldn't cancel the queued prompt",
      cancelFollowUp.execute({
        conversationId,
        targetCommandId: commandId,
        commandId: commandIdFor(`cancel:${commandId}`),
      }),
      cause => errorMessage(cause, 'Could not cancel the queued prompt.'),
    )
  }

  const canResumeQueued = (item: QueuedFollowUp) =>
    !busy &&
    !controls.blocked &&
    !intent &&
    !promoteFollowUp.pending &&
    queuedDispatchTarget(item, { scope, target }) !== null
  const dispatchQueued = (item: QueuedFollowUp) => {
    if (item !== controls.pausedQueueHead || busy || controls.blocked || intent) return
    const command = promoteQueuedCommand(item, {
      scope,
      target,
      controls,
      agentChoice,
      commandId: commandIdFor(`promote:${item.commandId}`),
    })
    if (!command) return
    void reportOperation(
      queuedToastId(item.commandId),
      "Couldn't resume the queued prompt",
      promoteFollowUp.execute(command),
      cause => errorMessage(cause, 'Dispatch outcome is unresolved. Refresh the Task snapshot before retrying.'),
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

  useErrorToast(`workspace:composer:${String(conversationId)}:branch`, "Couldn't switch branch", branchError)
  const selectBranch = (branch: string) => {
    setBranchError(null)
    if (choosingInitialCheckout && initialCheckout.mode === 'worktree') {
      initialCheckout.setBaseBranch(branch)
      return
    }
    if (!activeCheckout) return
    switchBranch
      .execute({ projectId: task.projectId, checkoutId: activeCheckout.id, branch })
      .catch((cause: unknown) => setBranchError(errorMessage(cause, 'Could not switch branches.')))
  }
  const scopedAgent =
    agentScope &&
    scopedAgentChanges(agentScope, connectionsData?.items ?? [], controls.declaredConfigOptions, connectionId)
  const changeConnection = (id: string) => {
    const locked = controls.lockedConnectionId
    if (!controls.canSwitchConnection || (locked && id !== locked)) return
    const unavailable = targetSelectionError({
      connectionId: id,
      detectedConnectionIds: target.detectedConnectionIds,
      inspected: null,
    })
    if (unavailable) {
      setError(unavailable)
      return
    }
    scopedAgent?.connection(id)
    agentSelection.chooseConnection(id, checkoutId, target.continuation)
  }
  const keepCurrent = () => {
    if (handoffTarget) {
      scopedAgent?.connection(handoffTarget.connectionId)
      agentSelection.keepConnection(handoffTarget.connectionId, checkoutId)
    } else setPreferences({ resumeNativeContext: true, resumeSessionId: '' })
  }
  const preparingCheckout = initialCheckout.preparing
  const lockedConnectionId = controls.lockedConnectionId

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
              {pendingStart?.state === 'uncertain' && (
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
          {target.unresolvedRun && (
            <details className="mb-2 rounded-md border px-3 py-2 text-sm">
              <summary className="cursor-pointer">Previous attempt needs review</summary>
              <p className="text-muted-foreground mt-2">
                Watchtower could not confirm how this attempt finished. It will not resend the message automatically.
                Review its Run in conversation history before deciding what to send next.
              </p>
            </details>
          )}
          <QueuedPromptList
            prompts={controls.queuedPrompts}
            pausedHead={controls.pausedQueueHead}
            cancelDisabled={cancelFollowUp.pending}
            canResume={canResumeQueued}
            onCancel={cancelQueued}
            onResume={dispatchQueued}
          />
          {followUpsData?.truncated && (
            <p className="mb-2 text-sm text-amber-700" role="status">
              Showing the first {followUpsData.items.length} queued prompts.
            </p>
          )}
          {sessionsData && (sessionsData.truncated || sessionsData.nextAfterId !== null) && (
            <p className="mb-2 text-sm text-amber-700" role="status">
              Native session list is not exhaustive; resume is disabled because all sessions could not be validated.
            </p>
          )}
          {snapshotData?.runCoverage?.truncated && (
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
          {!controls.actionStateReady && (
            <p className="text-muted-foreground mb-2 text-sm" role="status">
              {controls.loadingMessage}
            </p>
          )}
          {controls.actionStateReady && !target.contextComplete && (
            <p className="mb-2 text-sm text-amber-700" role="alert">
              Run snapshot is incomplete; sending and Stop are disabled.
            </p>
          )}
          {target.freshSessionRequested && (
            <FreshSessionNotice
              message={controls.freshSessionMessage}
              handoff={handoffTarget !== null}
              onKeep={keepCurrent}
            />
          )}
          {target.latestGoal && <AgentGoalNotice goal={target.latestGoal} />}
          {controls.submissionHint && !busy && (
            <p className="text-muted-foreground mb-2 text-xs" role="status">
              {controls.submissionHint}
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
          nativeCommands={controls.promptCommands}
          sideChat={
            coach
              ? undefined
              : { disabledReason: sideChatCommandBlock({ embedded, attachmentCount: 0 })?.reason ?? null }
          }
          reviewOwnerKey={coach ? undefined : conversationId}
          onOpenFile={onOpenFile}
          autoFocus={!embedded}
          placeholder={(!busy && placeholder) || controls.placeholder}
        >
          <ComposerInput>
            <ComposerAgentPicker
              connections={connectionsData?.items ?? []}
              connectionId={connectionId}
              modelId={target.chosenModelId}
              modeId={target.chosenModeId}
              choiceMade={target.choiceMade}
              ranModelId={target.ranModelId}
              reportedModelId={target.reportedModelId}
              configValues={controls.configValues}
              disabled={controls.agentPickerDisabled}
              inspection={inspected}
              pending={connectionInspection.pending}
              {...(lockedConnectionId ? { lockedConnectionId } : {})}
              access={{ ...access, onChange: changeAccessMode }}
              onConnectionChange={changeConnection}
              onModelChange={id => {
                scopedAgent?.model(id)
                agentSelection.chooseModel(id, controls.configValues, controls.declaredConfigOptions)
              }}
              onModeChange={(id, modelId) => {
                scopedAgent?.mode(id, modelId)
                agentSelection.chooseMode(id, modelId)
              }}
              onConfigValueChange={(id, value) => {
                scopedAgent?.configValue(id, value)
                setPreferences({ configValues: { ...controls.configValues, [id]: value } })
              }}
            />
            {/* The picker's footer always holds permissions, so the chip only shows a non-default mode. */}
            {access.mode !== defaultAccessMode && (
              <ComposerPermissionsChip mode={access.mode} options={access.options} onChange={changeAccessMode} />
            )}
            <ComposerActions>
              {controls.canStop && activeRun && (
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
                  disabled={controls.sendDisabled}
                  onClick={event => dispatchPrompt(event.metaKey || event.ctrlKey)}
                />
              )}
            </ComposerActions>
          </ComposerInput>
          {controls.showCheckoutStrip && activeCheckout && (
            <ComposerContextStrip>
              <ComposerCheckoutStrip
                mode={controls.shownCheckoutMode}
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
                  choosingInitialCheckout && initialCheckout.mode === 'worktree'
                    ? (initialChoice?.baseBranch ?? null)
                    : (branchesData?.current ?? null)
                }
                branches={branchesData}
                pending={switchBranch.pending || preparingCheckout}
                // A running agent works on the checked-out branch, so it stays put until the Run ends.
                disabled={busy || switchBranch.pending || preparingCheckout || Boolean(pendingStart) || Boolean(intent)}
                onBranchSelect={selectBranch}
                error={remoteErrorMessage(branches) ?? controls.checkoutError}
              />
            </ComposerContextStrip>
          )}
        </ComposerRoot>
        {controls.attachmentBlocked && <ComposerAttachmentNotice />}
      </div>
    </section>
  )
}
