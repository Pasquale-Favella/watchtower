import { useAtomSet } from '@effect/atom-react'
import { useHotkeys } from '@tanstack/react-hotkeys'

import { navigateToSection } from '@/renderer/platform/navigation'
import { SHORTCUTS } from '@/renderer/platform/shortcuts'

import { useWorkspaceProjectDialog } from '../projects/use-project-dialog.js'
import { isTerminalFocusTarget } from '../terminal/terminal-keys.js'
import { updateWorkspaceNavigationAtom } from './navigation-atoms.js'

export const WORKSPACE_SHORTCUTS = SHORTCUTS.filter(def => def.scope === 'workspace')

/** The app's popups render these roles; a closing one carries `data-closed`. */
export const OPEN_OVERLAY_SELECTOR = [
  '[role="dialog"]:not([data-closed])',
  '[role="alertdialog"]:not([data-closed])',
  '[role="menu"]:not([data-closed])',
].join(', ')

export function isOverlayOpen(root: Pick<ParentNode, 'querySelector'>): boolean {
  return root.querySelector(OPEN_OVERLAY_SELECTOR) !== null
}

/** Not while an overlay is open or a terminal has focus. */
export function shouldHandleWorkspaceHotkey(input: {
  readonly target: unknown
  readonly overlayOpen: boolean
}): boolean {
  return !input.overlayOpen && !isTerminalFocusTarget(input.target)
}

/** The key is claimed only once the guard passes, so a blocked press still reaches whatever owns it. */
export function useWorkspaceHotkeys(): void {
  const projectDialog = useWorkspaceProjectDialog()
  const updateNavigation = useAtomSet(updateWorkspaceNavigationAtom)

  useHotkeys(
    WORKSPACE_SHORTCUTS.map(def => ({
      hotkey: def.hotkey,
      callback: event => {
        if (!shouldHandleWorkspaceHotkey({ target: event.target, overlayOpen: isOverlayOpen(document) })) return
        event.preventDefault()
        switch (def.action) {
          case 'addProject':
            if (!projectDialog.isOpen) projectDialog.open()
            break
          case 'newChatWithoutProject':
            updateNavigation({ projectId: null, taskId: null, conversationId: null })
            navigateToSection('workspace')
            break
          case 'overview':
          case 'sessions':
          case 'pullRequests':
          case 'spend':
          case 'optimize':
          case 'models':
          case 'compare':
          case 'coachSkills':
          case 'workspace':
          case 'director':
          case 'automations':
          case 'settings':
          case 'refresh':
          case 'toggleSidebar':
          case 'commandPalette':
          case 'summonOrb':
            // Registered by their own owners and filtered out above; listed so the switch stays exhaustive.
            break
        }
      },
      options: { meta: { name: def.label, description: def.action } },
    })),
    { preventDefault: false, stopPropagation: false },
  )
}
