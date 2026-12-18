import { RegistryContext, useAtomValue } from '@effect/atom-react'
import type { ConversationId } from '@watchtower/shared/schemas/workspace'
import type { WorkspaceConversationPageItem } from '@watchtower/shared/schemas/workspace-store'
import { useCallback, useContext, useEffect, useEffectEvent, useRef } from 'react'

import {
  conversationSubmissionsAtom,
  hydratePendingStartStore,
  pendingStartStoreAtom,
  reconcileConversationSubmission,
  submissionMessageKeysAtom,
  updatePendingStartStoreAtom,
} from './pending-start-atoms.js'
import type { PendingStartCommand, PendingStartRecord } from './pending-start-state.js'

function browserStorage(): Storage | null {
  try {
    return typeof window === 'undefined' ? null : window.localStorage
  } catch {
    return null
  }
}

export function usePendingStart() {
  const registry = useContext(RegistryContext)
  const store = useAtomValue(pendingStartStoreAtom)
  const submissions = useAtomValue(conversationSubmissionsAtom)
  const messageKeys = useAtomValue(submissionMessageKeysAtom)

  useEffect(() => hydratePendingStartStore(registry, browserStorage()), [registry])

  const capture = useCallback(
    (input: {
      readonly conversationId: ConversationId
      readonly command: PendingStartCommand
      readonly rawDraft: string
    }) => {
      registry.set(updatePendingStartStoreAtom, {
        kind: 'capture',
        record: { ...input, state: 'pending', updatedAt: Date.now() },
      })
      return registry.get(pendingStartStoreAtom)
    },
    [registry],
  )
  const reconcile = useCallback(
    (conversationId: ConversationId, items: readonly WorkspaceConversationPageItem[]) => {
      reconcileConversationSubmission(registry, conversationId, items)
    },
    [registry],
  )
  /** Drops a captured start whose Run never began, such as a side chat that was deleted after a failed start. */
  const discard = useCallback(
    (conversationId: ConversationId, commandId: string) => {
      registry.set(updatePendingStartStoreAtom, { kind: 'clear', conversationId, commandId })
    },
    [registry],
  )

  return { store, submissions, messageKeys, capture, reconcile, discard }
}

/**
 * Hands `recover` each saved start of this Conversation that an earlier window left uncertain, once per command
 * while the caller is mounted. It watches the pending-start store itself, so a record restored when the store hydrates
 * is seen as soon as it lands. Call it after `usePendingStart`, whose effect hydrates the store first.
 */
export function useUncertainStartRecovery(
  conversationId: ConversationId,
  recover: (record: PendingStartRecord) => void,
): void {
  const registry = useContext(RegistryContext)
  const attempted = useRef('')
  const onUncertain = useEffectEvent(recover)
  useEffect(() => {
    return registry.subscribe(
      pendingStartStoreAtom,
      store => {
        const record = store.records[conversationId]
        if (record?.state !== 'uncertain' || attempted.current === record.command.commandId) return
        attempted.current = record.command.commandId
        onUncertain(record)
      },
      { immediate: true },
    )
  }, [registry, conversationId])
}
