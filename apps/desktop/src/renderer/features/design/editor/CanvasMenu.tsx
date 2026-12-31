import type { Hotkey } from '@tanstack/react-hotkeys'
import type { DesignScreenId } from '@watchtower/shared/schemas/design'

import {
  ContextMenuContent,
  ContextMenuItem,
  ContextMenuSeparator,
  ContextMenuShortcut,
} from '@/renderer/components/ui/context-menu'
import { displayShortcut } from '@/renderer/platform/shortcuts'

import type { CanvasPlace } from './canvas-commands'
import { useCanvasMenu } from './use-canvas-menu'
import { useMakeComponent } from './use-components'

/** The menu of what was right-clicked, which the press selected. */
export function CanvasMenu({
  place,
  onDeleteScreens,
}: {
  readonly place: CanvasPlace
  readonly onDeleteScreens: (screenIds: readonly DesignScreenId[]) => void
}) {
  return (
    <ContextMenuContent className="min-w-52">
      <Items place={place} onDeleteScreens={onDeleteScreens} />
    </ContextMenuContent>
  )
}

function Items({ place, onDeleteScreens }: React.ComponentProps<typeof CanvasMenu>) {
  const menu = useCanvasMenu(place)
  const making = useMakeComponent(place)
  if (menu.layerCount > 0)
    return (
      <>
        <Item label="Copy" shortcut="Mod+C" onClick={menu.copy} />
        <Item label="Cut" shortcut="Mod+X" onClick={menu.cut} />
        <Item label="Paste after" shortcut="Mod+V" onClick={menu.paste} />
        <Item label="Duplicate" shortcut="Mod+D" onClick={menu.duplicate} />
        <ContextMenuSeparator />
        <Item label="Group" shortcut="Mod+G" onClick={menu.group} />
        <Item label="Ungroup" shortcut="Mod+Shift+G" disabled={!menu.canUngroup} onClick={menu.ungroup} />
        <Item label="Move later" shortcut="Mod+]" onClick={() => menu.order(1)} />
        <Item label="Move earlier" shortcut="Mod+[" onClick={() => menu.order(-1)} />
        <Item label="Make component" disabled={!making.possible} onClick={making.start} />
        <ContextMenuSeparator />
        <Item label={menu.locked ? 'Unlock' : 'Lock'} onClick={menu.toggleLock} />
        <Item label="Hide" onClick={menu.hide} />
        <ContextMenuSeparator />
        <Item label="Delete" shortcut="Delete" destructive onClick={menu.remove} />
      </>
    )
  if (menu.screenIds.length === 0)
    return <p className="text-muted-foreground px-2 py-1 text-xs">Right-click a screen or a layer.</p>
  return (
    <>
      {menu.screenIds.length === 1 && (
        <>
          <Item label="Zoom to the screen" shortcut="Enter" onClick={menu.zoomToScreen} />
          <Item label="Paste" shortcut="Mod+V" disabled={!menu.ready} onClick={menu.paste} />
          <Item label="Duplicate" shortcut="Mod+D" disabled={!menu.ready} onClick={menu.duplicateScreen} />
          <ContextMenuSeparator />
        </>
      )}
      <Item label="Delete" shortcut="Delete" destructive onClick={() => onDeleteScreens(menu.screenIds)} />
    </>
  )
}

function Item({
  label,
  shortcut,
  destructive = false,
  disabled = false,
  onClick,
}: {
  readonly label: string
  readonly shortcut?: Hotkey
  readonly destructive?: boolean
  readonly disabled?: boolean
  readonly onClick: () => void
}) {
  return (
    <ContextMenuItem variant={destructive ? 'destructive' : 'default'} disabled={disabled} onClick={onClick}>
      {label}
      {shortcut && <ContextMenuShortcut>{displayShortcut(shortcut)}</ContextMenuShortcut>}
    </ContextMenuItem>
  )
}
