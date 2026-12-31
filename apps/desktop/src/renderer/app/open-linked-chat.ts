import { chatLinkSchema } from '@watchtower/shared/schemas/push'
import * as Schema from 'effect/Schema'

import {
  defaultWorkspaceNavigationState,
  WORKSPACE_NAVIGATION_STORAGE_KEY,
  workspaceNavigationStateSchema,
} from '@/renderer/features/workspace/navigation/workspace-navigation.js'
import { APP_VERTICAL_STORAGE_KEY } from '@/renderer/platform/atoms/app-vertical-atoms.js'
import { writePersisted } from '@/renderer/platform/atoms/persisted.js'
import { machineStorageKey, storeWindowMachine, takeOpensChat } from '@/renderer/platform/lib/window-machine.js'

const decodeLink = Schema.decodeUnknownOption(chatLinkSchema)

/** Stores the chat the page was opened on as its selection, then drops it from the address. */
export function openLinkedChat(page: Window): boolean {
  const link = decodeLink(Object.fromEntries(new URLSearchParams(page.location.search)))
  if (link._tag === 'None') return false
  const { chat, project, machine = null } = link.value
  storeWindowMachine(machine)
  writePersisted(
    page.localStorage,
    machineStorageKey(WORKSPACE_NAVIGATION_STORAGE_KEY, machine),
    workspaceNavigationStateSchema,
    {
      ...defaultWorkspaceNavigationState,
      projectId: project,
      taskId: chat,
    },
  )
  page.localStorage.setItem(APP_VERTICAL_STORAGE_KEY, 'workspace')
  page.history.replaceState(null, '', '/')
  return true
}

/** Imported before anything that reads the selection. */
export const isOpenedOnChat =
  typeof window !== 'undefined' && [openLinkedChat(window), takeOpensChat(window)].includes(true)
