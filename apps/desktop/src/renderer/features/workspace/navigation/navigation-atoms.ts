import type { ChatTarget } from '@watchtower/shared/rpc/shell'
import * as Atom from 'effect/reactivity/Atom'
import type * as AtomRegistry from 'effect/reactivity/AtomRegistry'

import { persistedAtom } from '@/renderer/platform/atoms/persisted.js'

import {
  defaultWorkspaceNavigationState,
  mergeWorkspaceNavigation,
  WORKSPACE_NAVIGATION_STORAGE_KEY,
  type WorkspaceNavigationState,
  workspaceNavigationStateSchema,
} from './workspace-navigation.js'

/** Read from storage on first use and saved on every change. */
export const workspaceNavigationAtom = persistedAtom(
  WORKSPACE_NAVIGATION_STORAGE_KEY,
  workspaceNavigationStateSchema,
  defaultWorkspaceNavigationState,
)

export const updateWorkspaceNavigationAtom = Atom.writable(
  get => get(workspaceNavigationAtom),
  (context, update: Partial<WorkspaceNavigationState>) => {
    context.set(workspaceNavigationAtom, mergeWorkspaceNavigation(context.get(workspaceNavigationAtom), update))
  },
)

/** Switches Project when the chat belongs to another one. */
export function selectWorkspaceChat(registry: AtomRegistry.AtomRegistry, chat: ChatTarget): void {
  registry.set(updateWorkspaceNavigationAtom, chat)
}
