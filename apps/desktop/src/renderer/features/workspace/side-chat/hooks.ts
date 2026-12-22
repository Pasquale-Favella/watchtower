import { RegistryContext, useAtomValue } from '@effect/atom-react'
import type { TaskId } from '@watchtower/shared/schemas/workspace'
import type {
  CreateSideChatRequest,
  SideChatBinding,
  SideChatBringBackReceipt,
} from '@watchtower/shared/schemas/workspace-side-chats'
import * as Option from 'effect/Option'
import * as AsyncResult from 'effect/reactivity/AsyncResult'
import { useContext, useEffect, useRef, useState } from 'react'

import { remoteOf } from '@/renderer/platform/hooks/use-remote-query.js'
import { remoteData, remoteErrorMessage } from '@/renderer/platform/lib/remote.js'

import { sideChatAgentPreference } from '../composer/composer-state.js'
import { useWorkspaceDraft } from '../drafts/use-workspace-draft.js'
import { useWorkspaceTaskSnapshot } from '../hooks.js'
import { useWorkspaceOperation } from '../use-workspace-operation.js'
import {
  bringBackSideChatAtom,
  createSideChatAtom,
  deleteSideChatAtom,
  emptySideChatListAtom,
  sideChatBindingAtom,
  sideChatListAtom,
  type SideChatTabInfo,
  sideChatTabsAtom,
} from './side-chat-atoms.js'
import { sideChatListWithLiveTitlesAtom, sideChatRunningCountAtom } from './side-chat-list-atoms.js'
import type { SideChatTabState } from './status.js'

const SIDE_CHAT_BINDING_POLL_MS = 3000

function isSideChatNotFound(cause: unknown): boolean {
  return typeof cause === 'object' && cause !== null && 'code' in cause && cause.code === 'not-found'
}

export function useSideChatBinding(id: string) {
  const registry = useContext(RegistryContext)
  const result = useAtomValue(sideChatBindingAtom(id))
  const failure = AsyncResult.error(result)
  // A deleted side chat fails its lookup with `not-found`; any other failure stays an error message.
  const deleted = Option.isSome(failure) && isSideChatNotFound(failure.value)
  useEffect(() => {
    if (deleted) return
    // The binding is not a workspace query, so an open pane polls it to notice a side chat deleted elsewhere.
    const timer = setInterval(() => registry.refresh(sideChatBindingAtom(id)), SIDE_CHAT_BINDING_POLL_MS)
    return () => clearInterval(timer)
  }, [deleted, id, registry])
  return { remote: remoteOf(result), deleted }
}
export function useSideChats(parentTaskId: TaskId | null) {
  const remote = remoteOf(
    useAtomValue(parentTaskId ? sideChatListWithLiveTitlesAtom(parentTaskId) : emptySideChatListAtom),
  )
  return { remote, items: remoteData(remote)?.items ?? [] }
}
export function useSideChatRunningCount(taskIds: readonly TaskId[]): number {
  return useAtomValue(sideChatRunningCountAtom(JSON.stringify(taskIds)))
}
export function useCreateSideChat() {
  const registry = useContext(RegistryContext)
  const command = useWorkspaceOperation(createSideChatAtom)
  const pending = useRef(false)
  const intent = useRef<CreateSideChatRequest | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [creating, setCreating] = useState(false)
  return {
    error,
    pending: creating,
    create: async (input: Omit<CreateSideChatRequest, 'commandId'>) => {
      if (pending.current) return null
      pending.current = true
      setCreating(true)
      setError(null)
      if (
        intent.current &&
        (intent.current.parentTaskId !== input.parentTaskId ||
          intent.current.parentConversationId !== input.parentConversationId ||
          intent.current.title !== input.title)
      )
        intent.current = null
      if (!intent.current) intent.current = { ...input, commandId: crypto.randomUUID() }
      try {
        const result = await command(intent.current)
        registry.refresh(sideChatListAtom(input.parentTaskId))
        intent.current = null
        return result
      } catch (cause) {
        setError(cause instanceof Error ? cause.message : 'Could not open a side chat.')
        throw cause
      } finally {
        pending.current = false
        setCreating(false)
      }
    },
  }
}
/** A close passes `onlyIfUnused`, so a side chat that already ran is kept. */
export function useDeleteSideChat() {
  const registry = useContext(RegistryContext)
  const command = useWorkspaceOperation(deleteSideChatAtom)
  const [error, setError] = useState<string | null>(null)
  const [pending, setPending] = useState(false)
  return {
    error,
    pending,
    remove: async (input: {
      readonly id: string
      readonly parentTaskId?: TaskId | null | undefined
      readonly onlyIfUnused?: boolean | undefined
    }): Promise<boolean> => {
      setPending(true)
      setError(null)
      try {
        const receipt = await command({ id: input.id, ...(input.onlyIfUnused ? { onlyIfUnused: true } : {}) })
        return receipt.deleted
      } catch (cause) {
        // A side chat that is already gone has nothing left to remove.
        if (isSideChatNotFound(cause)) return true
        setError(cause instanceof Error ? cause.message : 'Could not delete this side chat.')
        return false
      } finally {
        if (input.parentTaskId) registry.refresh(sideChatListAtom(input.parentTaskId))
        setPending(false)
      }
    },
  }
}
/** The main chat receives the history as a pending transfer for its next Run. */
export function useBringBackSideChat(id: string) {
  const command = useWorkspaceOperation(bringBackSideChatAtom)
  const [pending, setPending] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [receipt, setReceipt] = useState<SideChatBringBackReceipt | null>(null)
  return {
    pending,
    error,
    receipt,
    bringBack: async (): Promise<SideChatBringBackReceipt | null> => {
      if (pending) return null
      setPending(true)
      setError(null)
      try {
        const result = await command({ id })
        setReceipt(result)
        return result
      } catch (cause) {
        setError(cause instanceof Error ? cause.message : 'Could not bring back this side chat.')
        return null
      } finally {
        setPending(false)
      }
    },
  }
}
/** Once the title has changed, the closing pane re-reads the list, so the list keeps the new title. */
export function useSideChatTitleRefresh(parentTaskId: TaskId, title: string): void {
  const registry = useContext(RegistryContext)
  const [openedWithTitle] = useState(title)
  const renamed = title !== openedWithTitle
  useEffect(() => {
    if (!renamed) return
    return () => registry.refresh(sideChatListAtom(parentTaskId))
  }, [parentTaskId, registry, renamed])
}

/** Waits for the main chat's Runs, which name its agent when nobody picked one in the main composer. */
export function useSideChatPreferences({
  parentTaskId,
  parentConversationId,
  conversationId,
  checkoutId,
}: SideChatBinding): void {
  const parentSnapshot = useWorkspaceTaskSnapshot({ taskId: parentTaskId, runLimit: 100 })
  const parentLoaded = remoteData(parentSnapshot) !== null || remoteErrorMessage(parentSnapshot) !== null
  const parent = useWorkspaceDraft(parentConversationId)
  const side = useWorkspaceDraft(conversationId)
  const initialized = useRef(false)
  useEffect(() => {
    if (initialized.current || side.preferences || !parentLoaded) return
    initialized.current = true
    const parentTask = remoteData(parentSnapshot)
    // A fresh-session request is about the parent's own agent session, so the side chat does not inherit it.
    side.setPreferences({
      ...parent.preferences,
      ...sideChatAgentPreference({
        runs: parentTask?.runs ?? [],
        contexts: parentTask?.runContexts ?? [],
        conversationId: parentConversationId,
        preferences: parent.preferences,
      }),
      checkoutId,
      resumeNativeContext: true,
      resumeSessionId: '',
    })
  }, [checkoutId, parent.preferences, parentConversationId, parentLoaded, parentSnapshot, side])
}

export function useSideChatTabs(): Readonly<Record<string, SideChatTabInfo>> {
  return useAtomValue(sideChatTabsAtom)
}

export function usePublishSideChatTab(id: string, title: string, state: SideChatTabState | null): void {
  const registry = useContext(RegistryContext)
  useEffect(() => {
    // The same object when nothing changed keeps subscribers from re-rendering.
    registry.update(sideChatTabsAtom, tabs => {
      const current = tabs[id]
      return current?.title === title && current.state === state ? tabs : { ...tabs, [id]: { title, state } }
    })
  }, [registry, id, title, state])
  useEffect(
    () => () => {
      const remaining = Object.fromEntries(Object.entries(registry.get(sideChatTabsAtom)).filter(([key]) => key !== id))
      registry.set(sideChatTabsAtom, remaining)
    },
    [registry, id],
  )
}
