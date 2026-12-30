import { chatLinkToken } from '@watchtower/shared/chat-links'

import type { SidebarTask } from './sidebar-task-pages.js'

export type SidebarTaskMenuAction = 'rename' | 'copyLink' | 'copyId' | 'copyBranch' | 'archive' | 'unarchive'

export type SidebarTaskCopyAction = Extract<SidebarTaskMenuAction, 'copyLink' | 'copyId' | 'copyBranch'>

export interface SidebarTaskMenuItem {
  readonly kind: 'item'
  readonly action: SidebarTaskMenuAction
  readonly label: string
  readonly disabled: boolean
  readonly shortcut?: string
}

export interface SidebarTaskMenuSubmenu {
  readonly kind: 'submenu'
  readonly id: string
  readonly label: string
  readonly items: ReadonlyArray<SidebarTaskMenuItem>
}

export type SidebarTaskMenuEntry = SidebarTaskMenuItem | SidebarTaskMenuSubmenu

/** Null when the chat can be archived or unarchived. */
export type SidebarTaskArchiveBlock = 'run' | 'delegates' | null

const LIVE_RUN_STATUSES: ReadonlySet<string> = new Set([
  'queued',
  'starting',
  'running',
  'awaitingInput',
  'interruptRequested',
  'uncertain',
  'recoveryRequired',
])

export function isUnresolvedRunStatus(status: string | null | undefined): boolean {
  return LIVE_RUN_STATUSES.has(status ?? '')
}

/** Archiving takes the Delegated Tasks along, so their live Runs block it as much as the chat's own Run. */
export function sidebarTaskArchiveBlock(runtime: SidebarTask['runtime']): SidebarTaskArchiveBlock {
  if (runtime.pendingRequestKind || isUnresolvedRunStatus(runtime.runStatus)) return 'run'
  if ((runtime.delegatedChildren?.active ?? 0) > 0) return 'delegates'
  return null
}

export function sidebarTaskArchiveBlockMessage(block: Exclude<SidebarTaskArchiveBlock, null>): string {
  return block === 'run'
    ? 'Stop or resolve the active chat run before archiving.'
    : 'Wait for or stop its delegated tasks before archiving.'
}

/** Groups are split by separators. */
export function sidebarTaskMenu(
  task: Pick<SidebarTask, 'status' | 'runtime'>,
  options: { readonly archivePending: boolean },
): ReadonlyArray<ReadonlyArray<SidebarTaskMenuEntry>> {
  const branch = task.runtime.latestRun?.branch
  const archived = task.status === 'archived'
  return [
    [{ kind: 'item', action: 'rename', label: 'Rename…', disabled: false, shortcut: 'F2' }],
    [
      { kind: 'item', action: 'copyLink', label: 'Copy link', disabled: false },
      {
        kind: 'submenu',
        id: 'copyOther',
        label: 'Copy other',
        items: [
          { kind: 'item', action: 'copyId', label: 'Chat ID', disabled: false },
          ...(branch
            ? [{ kind: 'item' as const, action: 'copyBranch' as const, label: 'Branch', disabled: false }]
            : []),
        ],
      },
    ],
    [
      {
        kind: 'item',
        action: archived ? 'unarchive' : 'archive',
        label: archived ? 'Unarchive' : 'Archive',
        disabled: options.archivePending || sidebarTaskArchiveBlock(task.runtime) !== null,
      },
    ],
  ]
}

/**
 * Null when the chat has none. The composer makes a chip only of a token followed by whitespace, so a chat link keeps
 * its trailing space (ADR 0051).
 */
export function sidebarTaskCopyText(
  action: SidebarTaskCopyAction,
  task: Pick<SidebarTask, 'id' | 'title' | 'runtime'>,
): string | null {
  switch (action) {
    case 'copyLink':
      return chatLinkToken(task.title, { taskId: task.id })
    case 'copyId':
      return task.id
    case 'copyBranch':
      return task.runtime.latestRun?.branch ?? null
  }
}

export const SIDEBAR_TASK_COPY_NOTICE: Readonly<Record<SidebarTaskCopyAction, string>> = {
  copyLink: 'Chat link copied',
  copyId: 'Chat ID copied',
  copyBranch: 'Branch copied',
}
