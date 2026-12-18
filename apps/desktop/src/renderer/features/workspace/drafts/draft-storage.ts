import type { ConversationId } from '@watchtower/shared/schemas/workspace'

import {
  emptyWorkspaceDraftState,
  transitionWorkspaceDrafts,
  type WorkspaceComposerPreference,
  type WorkspaceComposerPreferences,
  type WorkspaceDraft,
  type WorkspaceDraftEffect,
  type WorkspaceDraftEvent,
  type WorkspaceDrafts,
  type WorkspaceDraftState,
  type WorkspaceDraftTransition,
} from './draft-machine.js'

export {
  WORKSPACE_DRAFT_MAX_CONVERSATIONS,
  WORKSPACE_DRAFT_MAX_LENGTH,
  WORKSPACE_DRAFT_RETENTION_MS,
  type WorkspaceComposerPreference,
  type WorkspaceComposerPreferences,
  type WorkspaceDraft,
  type WorkspaceDrafts,
} from './draft-machine.js'

const STORAGE_KEY = 'watchtower.workspace.drafts.v1'
const PREFERENCES_STORAGE_KEY = 'watchtower.workspace.composer-preferences.v1'

export type WorkspaceDraftStorage = Pick<Storage, 'getItem' | 'setItem' | 'removeItem'>

function readKey(storage: Pick<Storage, 'getItem'> | null, key: string): string | null {
  try {
    return storage?.getItem(key) ?? null
  } catch {
    return null
  }
}

/** Reads both stored slices for the `hydrate` event. */
export function readWorkspaceDraftStorage(
  storage: Pick<Storage, 'getItem'> | null,
  now = Date.now(),
): Extract<WorkspaceDraftEvent, { readonly type: 'hydrate' }> {
  return {
    type: 'hydrate',
    storedDrafts: readKey(storage, STORAGE_KEY),
    storedPreferences: readKey(storage, PREFERENCES_STORAGE_KEY),
    now,
  }
}

function perform(storage: WorkspaceDraftStorage, effect: WorkspaceDraftEffect) {
  if (effect.type === 'clear-drafts') storage.removeItem(STORAGE_KEY)
  else if (effect.type === 'save-drafts') storage.setItem(STORAGE_KEY, JSON.stringify(effect.drafts))
  else storage.setItem(PREFERENCES_STORAGE_KEY, JSON.stringify(effect.preferences))
}

/**
 * Performs a transition's storage writes. Editing stays available in this window when a write fails; a failed repair
 * write during `hydrate` leaves that slice empty.
 */
export function runWorkspaceDraftTransition(
  storage: WorkspaceDraftStorage | null,
  transition: WorkspaceDraftTransition,
): WorkspaceDraftState {
  let state = transition.state
  if (!storage) return state
  for (const effect of transition.effects) {
    try {
      perform(storage, effect)
    } catch {
      if (effect.type === 'save-drafts' && effect.reason === 'repair') state = { ...state, drafts: {} }
      if (effect.type === 'save-preferences' && effect.reason === 'repair') state = { ...state, preferences: {} }
    }
  }
  return state
}

/** Applies one event and performs its writes against `storage`. */
export function dispatchWorkspaceDrafts(
  storage: WorkspaceDraftStorage | null,
  state: WorkspaceDraftState,
  event: WorkspaceDraftEvent,
): WorkspaceDraftState {
  return runWorkspaceDraftTransition(storage, transitionWorkspaceDrafts(state, event))
}

export function readWorkspaceDrafts(
  storage: WorkspaceDraftStorage | null,
  now = Date.now(),
): Record<string, WorkspaceDraft> {
  const event = { ...readWorkspaceDraftStorage(storage, now), storedPreferences: null }
  return { ...runWorkspaceDraftTransition(storage, transitionWorkspaceDrafts(emptyWorkspaceDraftState, event)).drafts }
}

export function writeWorkspaceDraft(
  storage: WorkspaceDraftStorage | null,
  drafts: WorkspaceDrafts,
  conversationId: ConversationId,
  text: string,
  now = Date.now(),
): Record<string, WorkspaceDraft> {
  const state = { drafts, preferences: {} }
  return { ...dispatchWorkspaceDrafts(storage, state, { type: 'edit', conversationId, text, now }).drafts }
}

export function readWorkspaceComposerPreferences(
  storage: WorkspaceDraftStorage | null,
  now = Date.now(),
): Record<string, WorkspaceComposerPreference> {
  const event = { ...readWorkspaceDraftStorage(storage, now), storedDrafts: null }
  return {
    ...runWorkspaceDraftTransition(storage, transitionWorkspaceDrafts(emptyWorkspaceDraftState, event)).preferences,
  }
}

export function writeWorkspaceComposerPreference(
  storage: WorkspaceDraftStorage | null,
  preferences: WorkspaceComposerPreferences,
  conversationId: ConversationId,
  preference: Omit<WorkspaceComposerPreference, 'updatedAt'>,
  now = Date.now(),
): Record<string, WorkspaceComposerPreference> {
  const state = { drafts: {}, preferences }
  return {
    ...dispatchWorkspaceDrafts(storage, state, { type: 'set-preference', conversationId, preference, now }).preferences,
  }
}
