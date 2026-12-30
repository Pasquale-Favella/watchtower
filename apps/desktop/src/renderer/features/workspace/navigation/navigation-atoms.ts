import * as Atom from 'effect/reactivity/Atom'

import { persistedAtom, persistedStorageAtom, writePersisted } from '@/renderer/platform/atoms/persisted.js'
import { storedWindowMachine } from '@/renderer/platform/lib/window-machine.js'

import {
  defaultWorkspaceNavigationState,
  mergeWorkspaceNavigation,
  workspaceNavigationKey,
  type WorkspaceNavigationState,
  workspaceNavigationStateSchema,
} from './workspace-navigation.js'

/** Read from storage on first use and saved on every change. */
export const workspaceNavigationAtom = persistedAtom(
  workspaceNavigationKey(storedWindowMachine()),
  workspaceNavigationStateSchema,
  defaultWorkspaceNavigationState,
)

/** For the window's next load on that machine. */
export const selectChatOnMachineAtom = Atom.writable(
  () => undefined,
  (
    context,
    {
      machine,
      chat,
    }: { readonly machine: string; readonly chat: Pick<WorkspaceNavigationState, 'projectId' | 'taskId'> },
  ) =>
    writePersisted(context.get(persistedStorageAtom), workspaceNavigationKey(machine), workspaceNavigationStateSchema, {
      ...defaultWorkspaceNavigationState,
      ...chat,
    }),
)

export const updateWorkspaceNavigationAtom = Atom.writable(
  get => get(workspaceNavigationAtom),
  (context, update: Partial<WorkspaceNavigationState>) => {
    context.set(workspaceNavigationAtom, mergeWorkspaceNavigation(context.get(workspaceNavigationAtom), update))
  },
)
