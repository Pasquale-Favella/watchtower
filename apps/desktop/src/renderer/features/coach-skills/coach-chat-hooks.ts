import { RegistryContext, useAtomSet, useAtomValue } from '@effect/atom-react'
import type { TaskId } from '@watchtower/shared/schemas/workspace'
import { useCallback, useContext, useEffect } from 'react'

import { useWorkspaceEvents } from '@/renderer/features/workspace/public.js'
import { restartRpcQuery } from '@/renderer/platform/atoms/rpc-query.js'
import { pinWindowAtom, resultErrorMessage, useRemote } from '@/renderer/platform/hooks/use-remote-query.js'
import { dismissErrorToast, showErrorToast } from '@/renderer/platform/lib/error-toast.js'

import {
  coachChatKey,
  coachChatRequest,
  coachChatSlot,
  coachChatStartingAtom,
  discardCoachChatAtom,
  saveSkillAtom,
} from './coach-chat-atoms.js'

/** The one live coaching chat, found again after navigation and refreshed whenever the Workspace stream reconnects. */
export function useCoachChat() {
  const registry = useContext(RegistryContext)
  const chat = useRemote(coachChatSlot, coachChatRequest, undefined, coachChatKey)
  const { stream } = useWorkspaceEvents()
  useEffect(() => {
    if (stream.status === 'live') registry.set(coachChatSlot.refreshAtom, undefined)
  }, [registry, stream.status])
  const reload = useCallback(() => restartRpcQuery(registry, coachChatSlot), [registry])
  return { chat, reload }
}

const DISCARD_TOAST_ID = 'coach:discard-chat'

/** New chat: interrupts and purges the live coaching chat, then reloads the lookup. Failures surface as a toast. */
export function useDiscardCoachChat() {
  const registry = useContext(RegistryContext)
  const result = useAtomValue(discardCoachChatAtom)
  const execute = useAtomSet(discardCoachChatAtom, { mode: 'promise' })
  useEffect(() => pinWindowAtom(registry, discardCoachChatAtom), [registry])
  const discard = useCallback(
    async (taskId: TaskId): Promise<void> => {
      if (registry.get(discardCoachChatAtom).waiting) return
      dismissErrorToast(DISCARD_TOAST_ID)
      try {
        await execute({ payload: { taskId } })
        restartRpcQuery(registry, coachChatSlot)
      } catch {
        // Reported here, once: the pinned result keeps the failure, and a view mounting later must not raise it again.
        const message = resultErrorMessage(registry.get(discardCoachChatAtom))
        if (message !== null) showErrorToast(DISCARD_TOAST_ID, "Couldn't discard the chat", message)
      }
    },
    [execute, registry],
  )
  return { discard, discarding: result.waiting }
}

/** Whether the first message of a new chat is still being created and admitted. */
export const useCoachChatStarting = () => useAtomValue(coachChatStartingAtom)

/** Reports the first-message start to New chat; the setter stays valid after the composer unmounts. */
export const useSetCoachChatStarting = () => useAtomSet(coachChatStartingAtom)

export function useSaveSkill() {
  return useAtomSet(saveSkillAtom, { mode: 'promise' })
}
