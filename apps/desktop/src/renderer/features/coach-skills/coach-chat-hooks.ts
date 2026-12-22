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

/** Refreshed whenever the Workspace stream reconnects. */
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

export const useCoachChatStarting = () => useAtomValue(coachChatStartingAtom)

/** The setter stays valid after the composer unmounts. */
export const useSetCoachChatStarting = () => useAtomSet(coachChatStartingAtom)

export function useSaveSkill() {
  return useAtomSet(saveSkillAtom, { mode: 'promise' })
}
