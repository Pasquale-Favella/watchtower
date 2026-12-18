import * as Atom from 'effect/reactivity/Atom'

import { persistedAtom } from '@/renderer/platform/atoms/persisted.js'

import {
  defaultWorkspaceNavigationState,
  mergeWorkspaceNavigation,
  WORKSPACE_NAVIGATION_STORAGE_KEY,
  type WorkspaceNavigationState,
  workspaceNavigationStateSchema,
} from './workspace-navigation.js'

/** The window's Workspace selection, read from storage on first use and saved on every change. */
export const workspaceNavigationAtom = persistedAtom(
  WORKSPACE_NAVIGATION_STORAGE_KEY,
  workspaceNavigationStateSchema,
  defaultWorkspaceNavigationState,
)

/** Applies a partial navigation update; the persisted atom saves it. */
export const updateWorkspaceNavigationAtom = Atom.writable(
  get => get(workspaceNavigationAtom),
  (context, update: Partial<WorkspaceNavigationState>) => {
    context.set(workspaceNavigationAtom, mergeWorkspaceNavigation(context.get(workspaceNavigationAtom), update))
  },
)
