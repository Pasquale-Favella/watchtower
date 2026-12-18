import type { DraftTerminalTarget, TerminalTarget } from '@watchtower/shared/schemas/terminal'
import { SquareTerminal } from 'lucide-react'

import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from '@/renderer/components/ui/alert-dialog'

import { type RightPanelSurface, surfaceLabel, surfaceResource } from '../right-panel/right-panel-state.js'
import type { RightPanelSurfaceDefinition } from '../right-panel/surface-registry.js'
import type { RightPanelControls } from '../right-panel/use-right-panel.js'
import { useTerminalCloseConfirmation } from './use-terminal-close-confirmation.js'
import { useTerminalGroupActions } from './use-terminal-group-actions.js'
import { useTerminalGroupContext } from './use-terminal-group-context.js'
import { type TerminalExcerpt, WorkspaceTerminalPanel } from './WorkspaceTerminalDrawer.js'

/**
 * Terminal tabs, one terminal group each. Closing a tab whose terminals are still running asks first, then closes the
 * group; a tab left from a previous checkout keeps its terminals and offers a new one for the current checkout.
 */
export function useTerminalSurface({
  terminalTarget,
  retainedTerminalTarget,
  panel,
  onOpenLink,
  onAddToChat,
}: {
  readonly terminalTarget: TerminalTarget
  readonly retainedTerminalTarget?: DraftTerminalTarget | undefined
  readonly panel: RightPanelControls
  readonly onOpenLink: (url: string) => void
  readonly onAddToChat?: ((excerpt: TerminalExcerpt & { readonly label: string }) => void) | undefined
}): RightPanelSurfaceDefinition {
  const terminal = useTerminalGroupActions()
  const groupContext = useTerminalGroupContext(terminalTarget, retainedTerminalTarget)
  const { confirming, confirm, settle } = useTerminalCloseConfirmation()
  return {
    kinds: ['terminal'],
    icon: SquareTerminal,
    launcher: { label: 'Terminal', hint: 'Open a terminal tab', onAdd: () => panel.addSurface('terminal') },
    title: surface =>
      groupContext(surfaceResource(surface)).previousCheckout ? 'Terminal (previous checkout)' : surfaceLabel(surface),
    beforeClose: async (surface: RightPanelSurface) => {
      const context = groupContext(surfaceResource(surface))
      if (!(await terminal.hasRunning(context.target, context.groupId))) return true
      return confirm()
    },
    release: async (surface: RightPanelSurface) => {
      const context = groupContext(surfaceResource(surface))
      await terminal.closeGroup(context.target, context.groupId)
    },
    render: (surface, visible) => {
      const context = groupContext(surfaceResource(surface))
      return (
        <WorkspaceTerminalPanel
          target={context.target}
          groupId={context.groupId}
          onNewTerminal={context.previousCheckout ? () => panel.addSurface('terminal') : undefined}
          visible={visible}
          onOpenLink={onOpenLink}
          onAddToChat={onAddToChat}
        />
      )
    },
    overlay: (
      <AlertDialog
        open={confirming}
        onOpenChange={open => {
          if (!open) settle(false)
        }}
      >
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>Close running terminals?</AlertDialogTitle>
            <AlertDialogDescription>
              This stops the running processes in this tab and clears their history.
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel onClick={() => settle(false)}>Cancel</AlertDialogCancel>
            <AlertDialogAction variant="destructive" onClick={() => settle(true)}>
              Close terminals
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    ),
  }
}
