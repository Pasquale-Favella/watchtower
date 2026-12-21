import type { ComponentProps } from 'react'

import {
  ContextMenuContent,
  ContextMenuItem,
  ContextMenuSeparator,
  ContextMenuShortcut,
  ContextMenuSub,
  ContextMenuSubContent,
  ContextMenuSubTrigger,
} from '@/renderer/components/ui/context-menu'

import type {
  SidebarTaskMenuAction,
  SidebarTaskMenuEntry,
  SidebarTaskMenuItem as MenuItem,
} from './sidebar-task-menu.js'

/** The popup of a chat card's context menu: one item per entry, a submenu for nested entries, separators between groups. */
export function SidebarTaskMenuContent({
  groups,
  label,
  onAction,
  ...props
}: Omit<ComponentProps<typeof ContextMenuContent>, 'children'> & {
  readonly groups: ReadonlyArray<ReadonlyArray<SidebarTaskMenuEntry>>
  /** Names the menu for assistive technology, as "Chat actions for <title>". */
  readonly label: string
  readonly onAction: (action: SidebarTaskMenuAction) => void
}) {
  return (
    <ContextMenuContent data-slot="sidebar-task-menu" aria-label={label} className="w-48" {...props}>
      {groups.map((group, index) => (
        <SidebarTaskMenuGroup key={groupKey(group)} first={index === 0} group={group} onAction={onAction} />
      ))}
    </ContextMenuContent>
  )
}

function groupKey(group: ReadonlyArray<SidebarTaskMenuEntry>): string {
  return group.map(entry => (entry.kind === 'submenu' ? entry.id : entry.action)).join('|')
}

function SidebarTaskMenuGroup({
  first,
  group,
  onAction,
}: {
  readonly first: boolean
  readonly group: ReadonlyArray<SidebarTaskMenuEntry>
  readonly onAction: (action: SidebarTaskMenuAction) => void
}) {
  return (
    <>
      {!first && <ContextMenuSeparator />}
      {group.map(entry =>
        entry.kind === 'submenu' ? (
          <ContextMenuSub key={entry.id}>
            <ContextMenuSubTrigger>{entry.label}</ContextMenuSubTrigger>
            <ContextMenuSubContent className="w-36">
              {entry.items.map(item => (
                <SidebarTaskMenuItem key={item.action} item={item} onAction={onAction} />
              ))}
            </ContextMenuSubContent>
          </ContextMenuSub>
        ) : (
          <SidebarTaskMenuItem key={entry.action} item={entry} onAction={onAction} />
        ),
      )}
    </>
  )
}

function SidebarTaskMenuItem({
  item,
  onAction,
}: {
  readonly item: MenuItem
  readonly onAction: (action: SidebarTaskMenuAction) => void
}) {
  return (
    <ContextMenuItem disabled={item.disabled} onClick={() => onAction(item.action)}>
      {item.label}
      {item.shortcut && <ContextMenuShortcut>{item.shortcut}</ContextMenuShortcut>}
    </ContextMenuItem>
  )
}
