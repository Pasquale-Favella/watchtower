import type { AgentAccessMode } from '@watchtower/shared/schemas/execution'
import type { PromptAttachment } from '@watchtower/shared/schemas/prompt-context'
import type { DraftTerminalTarget } from '@watchtower/shared/schemas/terminal'
import type {
  ConversationId,
  ProjectId,
  TaskId,
  WorkspaceCheckout,
  WorkspaceCheckoutId,
} from '@watchtower/shared/schemas/workspace'
import type { WorkspaceProjectRegistration } from '@watchtower/shared/schemas/workspace-projects'

import type { WorkspaceCommandInput, WorkspaceRequest, WorkspaceResult } from '../lib.js'
import type { useNewChatDraft } from '../new-chat/new-chat-hooks.js'
import { transferDraftPanelContext } from '../panel-host/use-workspace-panel-context.js'
import type { useWorkspacePanelResources } from '../panel-host/use-workspace-panel-resources.js'
import type { usePendingStart } from '../pending-start/use-pending-start.js'
import type { ReviewComment } from '../review/review-comments.js'
import type { useReviewComments } from '../review/use-review-comments.js'
import {
  rememberRightPanelSurface,
  resourceSurface,
  transferRightPanelState,
} from '../right-panel/right-panel-state.js'
import type { useTerminalAdoption } from '../terminal/use-terminal-adoption.js'
import { PREVIOUS_CHECKOUT_DRAWER } from '../terminal/use-terminal-group-context.js'
import type { PromptAttachments } from './composer-types.js'

/** Everything a new chat's first send fixed, kept so a failed creation retries with the same command ids. */
export type CreationIntent = {
  readonly commandId: string
  readonly projectId: ProjectId | null
  readonly checkoutId: WorkspaceCheckoutId | null
  readonly connectionId: string
  readonly driverId: string
  readonly modelId: string | null
  readonly modeId: string | null
  readonly configValues: Readonly<Record<string, string>>
  readonly accessMode: AgentAccessMode
  /** Set when the chat runs in a new worktree created from this base branch. */
  readonly worktree: { readonly commandId: string; readonly baseBranch: string } | null
  readonly title: string
  readonly prompt: string
  readonly draftValue: string
  readonly attachments: readonly PromptAttachment[]
  readonly startCommandId: string
  readonly terminalTarget: DraftTerminalTarget
  readonly panelKey: string
  readonly reviewComments: readonly ReviewComment[]
}

type NewChatDraft = ReturnType<typeof useNewChatDraft>

export interface NewChatCreationDeps {
  /** The scratch or Coach Project a chat without a Project is created in. */
  readonly ensureProject: () => Promise<WorkspaceProjectRegistration>
  readonly createWorktree: (request: WorkspaceCommandInput<'workspace:createWorktree'>) => Promise<WorkspaceCheckout>
  readonly createTask: (
    request: WorkspaceRequest<'workspace:createTask'>,
  ) => Promise<WorkspaceResult<'workspace:createTask'>>
  readonly startRun: (command: WorkspaceRequest<'workspace:startRun'>) => Promise<unknown>
  /** Moves the draft's terminals, panels and resources to the new Task (not for a Coach chat). */
  readonly bindPanels: boolean
  readonly terminalAdoption: ReturnType<typeof useTerminalAdoption>
  readonly resources: Pick<ReturnType<typeof useWorkspacePanelResources>, 'bindTask'>
  readonly attachments: PromptAttachments
  readonly reviewComments: ReturnType<typeof useReviewComments>
  readonly pendingStarts: Pick<ReturnType<typeof usePendingStart>, 'capture'>
  readonly draftRef: { readonly current: string }
  readonly draft: Pick<
    NewChatDraft,
    'clearDraft' | 'copyDraftToConversation' | 'clearConversationDraft' | 'saveConversationPreference'
  >
  readonly currentProject: { readonly project: { readonly isScratch?: boolean | undefined } } | null
  readonly onStarted: (projectId: ProjectId, taskId: TaskId, conversationId: ConversationId) => void
  /** The Task exists: a later failure belongs to its Conversation, not to this creation. */
  readonly onCreated: () => void
  readonly onStarting: (starting: boolean) => void
  readonly setError: (error: string | null) => void
}

/**
 * Creates a new chat's Task (with its Project and worktree when needed), hands the draft, attachments and panels to
 * its Conversation, navigates there and starts the first Run. A failure before the Task exists is shown here, with the
 * intent kept for a retry.
 */
export async function runNewChatCreation(creation: CreationIntent, deps: NewChatCreationDeps): Promise<void> {
  const {
    ensureProject,
    createWorktree,
    createTask,
    startRun,
    bindPanels,
    terminalAdoption,
    resources,
    attachments,
    reviewComments,
    pendingStarts,
    draftRef,
    currentProject,
    onStarted,
    onCreated,
    onStarting,
    setError,
  } = deps
  const { clearDraft, copyDraftToConversation, clearConversationDraft, saveConversationPreference } = deps.draft
  try {
    let target: WorkspaceProjectRegistration | null = null
    let targetProjectId = creation.projectId
    if (!targetProjectId) {
      target = await ensureProject()
      targetProjectId = target.project.id
    }
    // The worktree is made on send, before the Task, so a refused worktree leaves nothing behind.
    const worktree = creation.worktree
      ? await createWorktree({
          commandId: creation.worktree.commandId,
          projectId: targetProjectId,
          baseBranch: creation.worktree.baseBranch,
        })
      : null
    const receipt = await createTask({
      commandId: creation.commandId,
      projectId: targetProjectId,
      title: creation.title,
      description: '',
    })
    onCreated()

    reviewComments.copyTo(receipt.conversationId, creation.reviewComments)
    const checkoutId = worktree?.id ?? target?.mainCheckout.id ?? creation.checkoutId
    if (bindPanels) {
      const adoptedTerminals = await terminalAdoption.adopt(
        creation.terminalTarget,
        receipt.taskId,
        checkoutId ?? undefined,
      )
      transferRightPanelState(creation.panelKey, receipt.taskId)
      const previousDrawer = terminalAdoption.drawerState(creation.terminalTarget)
      if (!adoptedTerminals && previousDrawer?.terminals?.length)
        rememberRightPanelSurface(
          receipt.taskId,
          resourceSurface('terminal', PREVIOUS_CHECKOUT_DRAWER),
          previousDrawer.open,
        )
      transferDraftPanelContext(creation.terminalTarget, creation.panelKey, receipt.taskId)
      await resources.bindTask(receipt.taskId).catch(() => undefined)
    }
    if (!checkoutId) {
      const retained = draftRef.current
      copyDraftToConversation(receipt.conversationId, retained)
      onStarted(targetProjectId, receipt.taskId, receipt.conversationId)
      return
    }

    const retained = draftRef.current
    copyDraftToConversation(receipt.conversationId, retained)
    attachments.copyTo(receipt.conversationId, creation.attachments)
    // A "No project" chat runs in a folder the server picks on its first Run. Pinning the scratch root
    // here would make the composer look for a native session in the wrong checkout on every follow-up.
    const scratch = (target ?? currentProject)?.project.isScratch === true
    saveConversationPreference(
      receipt.conversationId,
      scratch ? null : checkoutId,
      creation.connectionId,
      creation.modelId ?? '',
      creation.modeId ?? '',
      creation.accessMode,
      creation.configValues,
    )
    const command: WorkspaceRequest<'workspace:startRun'> = {
      commandId: creation.startCommandId,
      taskId: receipt.taskId,
      conversationId: receipt.conversationId,
      checkoutId,
      generation: 1,
      driverId: creation.driverId,
      connectionId: creation.connectionId,
      prompt: creation.prompt,
      attachments: creation.attachments,
      modelId: creation.modelId,
      modeId: creation.modeId,
      accessMode: creation.accessMode,
      ...(Object.keys(creation.configValues).length > 0 ? { configValues: creation.configValues } : {}),
      nativeSessionId: null,
      retryOfRunId: null,
    }
    const captured = pendingStarts.capture({
      conversationId: receipt.conversationId,
      command,
      rawDraft: creation.draftValue,
    })
    if (captured.error || captured.records[receipt.conversationId]?.command.commandId !== command.commandId) {
      onStarted(targetProjectId, receipt.taskId, receipt.conversationId)
      setError(captured.error ?? 'The Run intent could not be saved. It was not started.')
      return
    }
    onStarting(true)
    clearDraft(creation.draftValue)
    clearConversationDraft(receipt.conversationId, creation.draftValue)
    attachments.clearCaptured(creation.attachments)
    onStarted(targetProjectId, receipt.taskId, receipt.conversationId)
    try {
      await startRun(command)
      reviewComments.clearCaptured(creation.reviewComments)
      reviewComments.clearIn(receipt.conversationId, creation.reviewComments)
      attachments.clearIn(receipt.conversationId, creation.attachments)
    } catch {
      // The Conversation owns delivery errors after navigation.
    } finally {
      onStarting(false)
    }
  } catch (cause) {
    onCreated()
    setError(
      cause instanceof Error ? cause.message : 'Task creation could not be confirmed. Retry this command safely.',
    )
  }
}
