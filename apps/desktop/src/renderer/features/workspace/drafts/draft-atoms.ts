import type { ConversationId } from '@watchtower/shared/schemas/workspace'
import * as Atom from 'effect/reactivity/Atom'
import type * as AtomRegistry from 'effect/reactivity/AtomRegistry'

import { emptyWorkspaceDraftState, type WorkspaceDraftEvent } from './draft-machine.js'
import {
  dispatchWorkspaceDrafts,
  readWorkspaceDraftStorage,
  type WorkspaceComposerPreference,
  type WorkspaceComposerPreferences,
  type WorkspaceDrafts,
  type WorkspaceDraftStorage,
} from './draft-storage.js'

export const workspaceDraftsAtom = Atom.keepAlive(Atom.make<WorkspaceDrafts>({}))
export const workspaceComposerPreferencesAtom = Atom.keepAlive(Atom.make<WorkspaceComposerPreferences>({}))
const workspaceDraftStorageAtom = Atom.keepAlive(Atom.make<WorkspaceDraftStorage | null>(null))
const hydratedRegistries = new WeakSet<AtomRegistry.AtomRegistry>()

/** Applies a draft event to both slices and performs the storage writes it returns. */
export const dispatchWorkspaceDraftsAtom = Atom.writable(
  get => get(workspaceDraftsAtom),
  (context, event: WorkspaceDraftEvent) => {
    const next = dispatchWorkspaceDrafts(
      context.get(workspaceDraftStorageAtom),
      { drafts: context.get(workspaceDraftsAtom), preferences: context.get(workspaceComposerPreferencesAtom) },
      event,
    )
    context.set(workspaceDraftsAtom, next.drafts)
    context.set(workspaceComposerPreferencesAtom, next.preferences)
  },
)

export function hydrateWorkspaceDrafts(
  registry: AtomRegistry.AtomRegistry,
  storage: WorkspaceDraftStorage | null,
): void {
  if (hydratedRegistries.has(registry)) return
  hydratedRegistries.add(registry)
  registry.set(workspaceDraftStorageAtom, storage)
  const next = dispatchWorkspaceDrafts(storage, emptyWorkspaceDraftState, readWorkspaceDraftStorage(storage))
  registry.set(workspaceDraftsAtom, next.drafts)
  registry.set(workspaceComposerPreferencesAtom, next.preferences)
}

export const updateWorkspaceDraftAtom = Atom.writable(
  get => get(workspaceDraftsAtom),
  (context, update: { readonly conversationId: ConversationId; readonly text: string }) => {
    context.set(dispatchWorkspaceDraftsAtom, { type: 'edit', ...update, now: Date.now() })
  },
)

export const updateWorkspaceComposerPreferenceAtom = Atom.writable(
  get => get(workspaceComposerPreferencesAtom),
  (
    context,
    update: {
      readonly conversationId: ConversationId
      readonly preference: Omit<WorkspaceComposerPreference, 'updatedAt'>
    },
  ) => {
    context.set(dispatchWorkspaceDraftsAtom, { type: 'merge-preference', ...update, now: Date.now() })
  },
)
