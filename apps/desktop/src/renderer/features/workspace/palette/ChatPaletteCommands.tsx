import { chatLinkToken } from '@watchtower/shared/chat-links'
import {
  Archive,
  ArchiveRestore,
  FileDiff,
  Files,
  GitPullRequest,
  Globe,
  Link,
  PanelRight,
  SquareMenu,
  SquareTerminal,
} from 'lucide-react'

import { usePaletteCommands } from '@/renderer/platform/hooks/use-palette-commands'
import { PALETTE_ORDER, type PaletteAction } from '@/renderer/platform/lib/palette'

import { isMac, submitModifier } from '../platform-labels.js'
import type { RightPanelControls } from '../right-panel/use-right-panel.js'
import { type ChatCommandTarget, copyChatText, useToggleChatArchived } from '../sidebar/use-chat-commands.js'
import { terminalShortcutLabel } from '../terminal/terminal-keys.js'

/** The chat on screen, or the new chat being written when `task` is absent. */
export function ChatPaletteCommands({
  task,
  busy = false,
  diffAvailable,
  panel,
  onToggleDetails,
  onToggleTerminal,
  onOpenBrowser,
}: {
  readonly task?: ChatCommandTarget | undefined
  /** An active Run blocks archiving. */
  readonly busy?: boolean
  readonly diffAvailable: boolean
  readonly panel: RightPanelControls
  readonly onToggleDetails: () => void
  readonly onToggleTerminal: () => void
  readonly onOpenBrowser: () => void
}): null {
  const { toggleArchived, pending: archivePending } = useToggleChatArchived()
  const archived = task?.status === 'archived'

  const commands: PaletteAction[] = [
    {
      id: 'chat:terminal',
      label: 'Toggle terminal',
      icon: <SquareTerminal />,
      shortcut: terminalShortcutLabel('toggle', isMac),
      run: onToggleTerminal,
    },
    ...(diffAvailable
      ? [
          {
            id: 'chat:diff',
            label: 'Open diff',
            icon: <FileDiff />,
            keywords: ['changes', 'review'],
            shortcut: `${submitModifier}+D`,
            run: () => panel.openSurface('diff'),
          },
        ]
      : []),
    { id: 'chat:files', label: 'Open files', icon: <Files />, run: () => panel.openSurface('files') },
    { id: 'chat:browser', label: 'Open browser', icon: <Globe />, keywords: ['preview'], run: onOpenBrowser },
    {
      id: 'chat:pull-requests',
      label: 'Open pull requests',
      icon: <GitPullRequest />,
      run: () => panel.openSurface('pull-requests'),
    },
    {
      id: 'chat:right-panel',
      label: 'Toggle right panel',
      icon: <PanelRight />,
      shortcut: `${submitModifier}+Alt+B`,
      run: panel.toggle,
    },
    { id: 'chat:details', label: 'Toggle conversation details', icon: <SquareMenu />, run: onToggleDetails },
    ...(task
      ? [
          {
            id: 'chat:copy-link',
            label: 'Copy chat link',
            icon: <Link />,
            run: () => void copyChatText(task.id, 'copyLink', chatLinkToken(task.title, { taskId: task.id })),
          },
          {
            id: 'chat:archive',
            label: archived ? 'Unarchive chat' : 'Archive chat',
            icon: archived ? <ArchiveRestore /> : <Archive />,
            disabled: busy || archivePending,
            run: () => void toggleArchived(task),
          },
        ]
      : []),
  ]
  usePaletteCommands('workspace:chat', PALETTE_ORDER.selection, [
    { id: 'workspace:chat', heading: task ? 'This chat' : 'New chat', commands },
  ])
  return null
}
