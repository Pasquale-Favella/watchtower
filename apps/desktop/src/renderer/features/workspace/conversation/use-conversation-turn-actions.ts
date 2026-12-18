import { RegistryContext, useAtomValue } from '@effect/atom-react'
import { replyLinkToken } from '@watchtower/shared/reply-links'
import type { ConversationFork } from '@watchtower/shared/schemas/conversation-forks'
import type { AgentRunId, ConversationId, TaskId } from '@watchtower/shared/schemas/workspace'
import { useContext, useState } from 'react'

import { remoteOf } from '@/renderer/platform/hooks/use-remote-query.js'
import { showErrorToast } from '@/renderer/platform/lib/error-toast.js'
import { remoteData } from '@/renderer/platform/lib/remote.js'

import { useComposerPreferenceSeed, useDraftReply } from '../drafts/use-workspace-draft.js'
import { useForkConversation } from '../hooks.js'
import { useWorkspaceNavigation } from '../navigation/use-workspace-navigation.js'
import { conversationForkLinksAtom, noConversationForkLinksAtom } from './conversation-fork-atoms.js'

/** One finished assistant turn an action applies to: its Run and the text it answered with. */
export interface TurnActionTarget {
  readonly runId: AgentRunId
  readonly text: string
}

/** What the timeline offers under assistant turns, and the fork links it shows (ADR 0056). */
export interface ConversationTurnActions {
  /** The chat and turn this Conversation was forked from. */
  readonly origin: ConversationFork | null
  /** The chats forked from each turn of this Conversation, newest first. */
  readonly forksByRunId: ReadonlyMap<string, readonly ConversationFork[]>
  /** Absent where a turn cannot be forked, as in an archived chat. */
  readonly fork?: ((target: TurnActionTarget) => void) | undefined
  /** The turn being forked; its button is busy and the others wait. */
  readonly forkingRunId: string | null
  /** Absent where the chat has no composer to reply from. */
  readonly reply?: ((target: TurnActionTarget, trigger: HTMLElement) => void) | undefined
}

const FORK_ERROR_TOAST = 'conversation-fork-failed'

/** The composer choices a forked chat starts with: the agent, model, mode, access and checkout of the source turn. */
function forkComposerPreference({ agent }: ConversationFork) {
  return {
    checkoutId: agent.checkoutId,
    connectionId: agent.connectionId,
    ...(agent.modelId ? { modelId: agent.modelId } : {}),
    ...(agent.modeId ? { modeId: agent.modeId } : {}),
    ...(agent.accessMode ? { accessMode: agent.accessMode } : {}),
  }
}

function errorMessage(cause: unknown): string | null {
  return typeof cause === 'object' && cause !== null && 'message' in cause && typeof cause.message === 'string'
    ? cause.message
    : null
}

const COMPOSER_INPUT = '[data-slot="composer-input"] [contenteditable="true"]'

/**
 * Focuses the composer nearest the timeline the reply was asked from, with the caret after the reply chip. The editor
 * renders the new draft on its next frame, so the focus waits for it.
 */
function focusComposerNear(trigger: HTMLElement): void {
  requestAnimationFrame(() => {
    let scope = trigger.parentElement
    while (scope && !scope.querySelector(COMPOSER_INPUT)) scope = scope.parentElement
    const editor = scope?.querySelector<HTMLElement>(COMPOSER_INPUT)
    if (!editor) return
    editor.focus()
    const selection = editor.ownerDocument.getSelection()
    if (!selection) return
    const range = editor.ownerDocument.createRange()
    range.selectNodeContents(editor)
    range.collapse(false)
    selection.removeAllRanges()
    selection.addRange(range)
  })
}

/**
 * Fork and reply for the assistant turns of one chat. A fork opens the new chat once it exists, with the source turn's
 * agent, model, mode and checkout chosen in its composer; a reply puts a chip naming the response in this chat's draft.
 */
export function useConversationTurnActions({
  taskId,
  conversationId,
  canFork,
  canReply,
}: {
  readonly taskId: TaskId
  readonly conversationId: ConversationId | null
  readonly canFork: boolean
  readonly canReply: boolean
}): ConversationTurnActions {
  const registry = useContext(RegistryContext)
  const links = remoteData(
    remoteOf(useAtomValue(conversationId ? conversationForkLinksAtom(conversationId) : noConversationForkLinksAtom)),
  )
  const forkCommand = useForkConversation()
  const seedPreference = useComposerPreferenceSeed()
  const replyInDraft = useDraftReply()
  const { openChat } = useWorkspaceNavigation()
  const [forkingRunId, setForkingRunId] = useState<string | null>(null)

  const forksByRunId = new Map<string, ConversationFork[]>()
  for (const fork of links?.forks ?? []) {
    const forks = forksByRunId.get(fork.sourceRunId) ?? []
    forks.push(fork)
    forksByRunId.set(fork.sourceRunId, forks)
  }

  const fork = async ({ runId }: TurnActionTarget) => {
    if (!conversationId || forkingRunId !== null) return
    setForkingRunId(runId)
    try {
      const created = await forkCommand.execute({
        sourceTaskId: taskId,
        sourceConversationId: conversationId,
        throughRunId: runId,
      })
      seedPreference(created.conversationId, forkComposerPreference(created))
      registry.refresh(conversationForkLinksAtom(conversationId))
      setForkingRunId(null)
      openChat({ projectId: created.projectId, taskId: created.taskId, conversationId: created.conversationId })
    } catch (cause) {
      setForkingRunId(null)
      showErrorToast(FORK_ERROR_TOAST, 'Could not fork this response', errorMessage(cause))
    }
  }

  const reply = (target: TurnActionTarget, trigger: HTMLElement) => {
    if (!conversationId) return
    replyInDraft(conversationId, replyLinkToken(target.text, { taskId, conversationId, runId: target.runId }))
    focusComposerNear(trigger)
  }

  return {
    origin: links?.origin ?? null,
    forksByRunId,
    forkingRunId,
    ...(canFork && conversationId ? { fork: (target: TurnActionTarget) => void fork(target) } : {}),
    ...(canReply && conversationId ? { reply } : {}),
  }
}
