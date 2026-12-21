import type { ConversationId } from '@watchtower/shared/schemas/workspace'
import type { WorkspaceConversationPageItem } from '@watchtower/shared/schemas/workspace-store'
import * as Atom from 'effect/reactivity/Atom'
import type * as AtomRegistry from 'effect/reactivity/AtomRegistry'

import { type ConversationSubmission, submissionEcho } from '../conversation/submission-state.js'
import { hydratingPendingStartStore, type PendingStartEvent } from './pending-start-machine.js'
import {
  dispatchPendingStart,
  type PendingStartRecord,
  type PendingStartStorage,
  type PendingStartStore,
  readPendingStartStore,
} from './pending-start-state.js'

export const pendingStartStoreAtom = Atom.keepAlive(Atom.make<PendingStartStore>(hydratingPendingStartStore))
export const conversationSubmissionsAtom = Atom.keepAlive(
  Atom.make<Readonly<Record<string, ConversationSubmission>>>({}),
)
export const submissionMessageKeysAtom = Atom.keepAlive(Atom.make<Readonly<Record<string, string>>>({}))
const pendingStartStorageAtom = Atom.keepAlive(Atom.make<PendingStartStorage | null>(null))
const hydratedRegistries = new WeakSet<AtomRegistry.AtomRegistry>()

export function hydratePendingStartStore(
  registry: AtomRegistry.AtomRegistry,
  storage: PendingStartStorage | null,
): void {
  if (hydratedRegistries.has(registry)) return
  hydratedRegistries.add(registry)
  registry.set(pendingStartStorageAtom, storage)
  registry.set(pendingStartStoreAtom, readPendingStartStore(storage))
  const saved = registry.get(pendingStartStoreAtom)
  registry.set(
    conversationSubmissionsAtom,
    Object.fromEntries(
      Object.entries(saved.records).map(([id, record]) => [
        id,
        { record, runId: null, state: 'reconnecting' as const, error: null },
      ]),
    ),
  )
}

type PendingStartAction =
  | { readonly kind: 'capture'; readonly record: PendingStartRecord }
  | {
      readonly kind: 'uncertain'
      readonly conversationId: PendingStartRecord['conversationId']
      readonly commandId: string
    }
  | {
      readonly kind: 'clear'
      readonly conversationId: PendingStartRecord['conversationId']
      readonly commandId: string
    }

function pendingStartEvent(action: PendingStartAction): PendingStartEvent {
  switch (action.kind) {
    case 'capture':
      return {
        type: 'capture',
        conversationId: action.record.conversationId,
        command: action.record.command,
        rawDraft: action.record.rawDraft,
        now: action.record.updatedAt,
      }
    case 'uncertain':
      return {
        type: 'mark-uncertain',
        conversationId: action.conversationId,
        commandId: action.commandId,
        now: Date.now(),
      }
    case 'clear':
      return { type: 'clear', conversationId: action.conversationId, commandId: action.commandId }
  }
}

export const updatePendingStartStoreAtom = Atom.writable(
  get => get(pendingStartStoreAtom),
  (context, action: PendingStartAction) => {
    const next = dispatchPendingStart(
      context.get(pendingStartStorageAtom),
      context.get(pendingStartStoreAtom),
      pendingStartEvent(action),
    )
    context.set(pendingStartStoreAtom, next)
    if (action.kind === 'capture' && !next.error) {
      const record = next.records[action.record.conversationId]
      if (record)
        context.set(conversationSubmissionsAtom, {
          ...context.get(conversationSubmissionsAtom),
          [record.conversationId]: { record, runId: null, state: 'sending', error: null },
        })
    }
  },
)

export function reconcileConversationSubmission(
  registry: AtomRegistry.AtomRegistry,
  conversationId: ConversationId,
  items: readonly WorkspaceConversationPageItem[],
): void {
  const current = registry.get(conversationSubmissionsAtom)[conversationId]
  if (!current) return
  const echo = submissionEcho(current, items)
  if (!echo?.userMessage) return
  registry.set(
    submissionMessageKeysAtom,
    Object.fromEntries(
      Object.entries({
        ...registry.get(submissionMessageKeysAtom),
        [echo.userMessage.id]: `message:pending:${current.record.command.commandId}`,
      }).slice(-200),
    ),
  )
  registry.set(updatePendingStartStoreAtom, {
    kind: 'clear',
    conversationId,
    commandId: current.record.command.commandId,
  })
  const { [conversationId]: removed, ...remaining } = registry.get(conversationSubmissionsAtom)
  void removed
  registry.set(conversationSubmissionsAtom, remaining)
}
