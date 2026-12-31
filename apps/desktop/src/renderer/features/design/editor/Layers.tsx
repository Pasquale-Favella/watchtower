import type { DesignScreen } from '@watchtower/shared/schemas/design'
import { ChevronRight, Component, Eye, EyeOff, Image, Lock, LockOpen, PenTool, Square, Type } from 'lucide-react'
import { useCallback, useRef, useState } from 'react'

import { Button } from '@/renderer/components/ui/button'
import { Input } from '@/renderer/components/ui/input'
import { cn } from '@/renderer/platform/lib/utils'

import type { CanvasPlace } from './canvas-commands'
import type { LayerKind, LayerRow } from './document'
import type { Place } from './edits'
import { Opening } from './Opening'
import { useLayers } from './use-panels'

const ICON = { box: Square, text: Type, image: Image, vector: PenTool } as const satisfies Record<LayerKind, unknown>
const INDENT = 14

type Side = 'before' | 'inside' | 'after'
interface DropTarget {
  readonly key: string
  readonly side: Side
}

const holds = (row: LayerRow): boolean => row.layer.kind === 'box'

/** Where the pointer is on a row: its edges mean beside the layer, its middle means inside. */
function sideAt(row: LayerRow, event: React.DragEvent<HTMLElement>): Side {
  const { top, height } = event.currentTarget.getBoundingClientRect()
  const at = (event.clientY - top) / height
  if (!holds(row)) return at < 0.5 ? 'before' : 'after'
  return at < 0.3 ? 'before' : at > 0.7 && !row.open ? 'after' : 'inside'
}

function placeAt(rows: readonly LayerRow[], row: LayerRow, side: Side): Place {
  if (side === 'inside') return { parentKey: row.layer.key, beforeKey: null }
  if (side === 'before') return { parentKey: row.parentKey, beforeKey: row.layer.key }
  const siblings = rows.filter(({ parentKey }) => parentKey === row.parentKey)
  return { parentKey: row.parentKey, beforeKey: siblings[siblings.indexOf(row) + 1]?.layer.key ?? null }
}

/** The layers of the selected screen, in the order of its page. */
export function Layers({ place, screen }: { readonly place: CanvasPlace; readonly screen: DesignScreen }) {
  const layers = useLayers(place, screen)
  const { rows, keys, select } = layers
  const [renaming, setRenaming] = useState<string | null>(null)
  const [drop, setDrop] = useState<DropTarget | null>(null)
  const dragged = useRef<readonly string[]>([])
  const list = useRef<HTMLUListElement>(null)

  if (!rows) return <Opening place={place} screen={screen} />
  if (rows.length === 0)
    return <p className="text-muted-foreground px-2 py-1 text-xs">Empty. Draw on the screen to add a layer.</p>

  const focusRow = (key: string | undefined) => {
    if (key === undefined) return
    select([key])
    list.current?.querySelector<HTMLElement>(`[data-layer="${CSS.escape(key)}"]`)?.focus()
  }
  const step = (key: string | undefined, extend: boolean) => {
    focusRow(key)
    if (key !== undefined && extend) select([key, ...keys.filter(item => item !== key)])
  }
  const press = (key: string, event: React.MouseEvent) => {
    const from = rows.findIndex(({ layer }) => layer.key === keys.at(-1))
    const to = rows.findIndex(({ layer }) => layer.key === key)
    if (event.shiftKey && from !== -1)
      select([
        ...rows
          .slice(Math.min(from, to), Math.max(from, to) + 1)
          .map(({ layer }) => layer.key)
          .filter(item => item !== keys.at(-1)),
        ...keys.slice(-1),
      ])
    else if (event.ctrlKey || event.metaKey)
      select(keys.includes(key) ? keys.filter(item => item !== key) : [...keys, key])
    else select([key])
  }
  const onRowKey = (event: React.KeyboardEvent, row: LayerRow, index: number) => {
    if (event.target !== event.currentTarget) return
    const { key } = row.layer
    const command = event.ctrlKey || event.metaKey
    if (event.key === 'ArrowDown' && !command && !event.altKey) step(rows[index + 1]?.layer.key, event.shiftKey)
    else if (event.key === 'ArrowUp' && !command && !event.altKey) step(rows[index - 1]?.layer.key, event.shiftKey)
    else if (event.key === 'Home') focusRow(rows[0]?.layer.key)
    else if (event.key === 'End') focusRow(rows.at(-1)?.layer.key)
    else if (event.key === 'ArrowRight') {
      if (row.open === false) layers.toggle(key, true)
      else if (row.open) focusRow(rows[index + 1]?.layer.key)
    } else if (event.key === 'ArrowLeft') {
      if (row.open) layers.toggle(key, false)
      else focusRow(row.parentKey ?? undefined)
    } else if (event.key === 'Enter' || event.key === ' ') select([key])
    else if (event.key === 'F2') setRenaming(key)
    else if (event.key === 'Delete' || event.key === 'Backspace') {
      const next = rows[index + 1] ?? rows[index - 1]
      layers.remove()
      focusRow(next?.layer.key)
    } else if (!layers.key(event.nativeEvent)) return
    event.preventDefault()
    event.stopPropagation()
  }
  const tabStop = rows.find(({ layer }) => layer.key === keys[0]) ?? rows[0]

  return (
    <ul
      ref={list}
      role="tree"
      aria-label={`Layers of ${screen.name}`}
      aria-multiselectable
      className="flex flex-col"
      onPointerLeave={() => layers.hover(null)}
      onDragLeave={() => setDrop(null)}
      onCopy={event => layers.copy(event.nativeEvent)}
      onCut={event => layers.copy(event.nativeEvent)}
      onPaste={event => layers.paste(event.nativeEvent)}
    >
      {rows.map((row, index) => (
        <Row
          key={row.layer.key}
          row={row}
          selected={keys.includes(row.layer.key)}
          hovered={layers.hoveredKey === row.layer.key}
          tabStop={row === tabStop}
          renaming={renaming === row.layer.key}
          drop={drop?.key === row.layer.key ? drop.side : null}
          onKeyDown={event => onRowKey(event, row, index)}
          onPress={event => press(row.layer.key, event)}
          onContextMenu={() => {
            if (!keys.includes(row.layer.key)) select([row.layer.key])
          }}
          onHover={() => layers.hover(row.layer.key)}
          onToggle={() => layers.toggle(row.layer.key, row.open === false)}
          onRename={() => setRenaming(row.layer.key)}
          onRenamed={name => {
            setRenaming(null)
            if (name !== row.layer.name) layers.rename(row.layer.key, name)
            focusRow(row.layer.key)
          }}
          onLock={() => layers.toggleLock(row.layer.key)}
          onHide={() => layers.toggleHidden(row.layer.key)}
          onDragStart={event => {
            dragged.current = keys.includes(row.layer.key) ? keys : [row.layer.key]
            event.dataTransfer.effectAllowed = 'move'
            event.dataTransfer.setData('text/plain', row.layer.name)
          }}
          onDragOver={event => {
            if (dragged.current.length === 0) return
            event.preventDefault()
            const side = sideAt(row, event)
            if (drop?.key !== row.layer.key || drop.side !== side) setDrop({ key: row.layer.key, side })
          }}
          onDrop={event => {
            event.preventDefault()
            const target = placeAt(rows, row, sideAt(row, event))
            const moved = dragged.current.filter(key => key !== target.beforeKey && key !== target.parentKey)
            setDrop(null)
            if (moved.length > 0) layers.move(moved, target)
          }}
          onDragEnd={() => {
            dragged.current = []
            setDrop(null)
          }}
        />
      ))}
    </ul>
  )
}

function Row({
  row: { layer, depth, open },
  selected,
  hovered,
  tabStop,
  renaming,
  drop,
  onPress,
  onHover,
  onToggle,
  onRename,
  onRenamed,
  onLock,
  onHide,
  ...events
}: {
  readonly row: LayerRow
  readonly selected: boolean
  readonly hovered: boolean
  readonly tabStop: boolean
  readonly renaming: boolean
  readonly drop: Side | null
  readonly onPress: (event: React.MouseEvent) => void
  readonly onHover: () => void
  readonly onToggle: () => void
  readonly onRename: () => void
  readonly onRenamed: (name: string) => void
  readonly onLock: () => void
  readonly onHide: () => void
} & Pick<
  React.ComponentProps<'li'>,
  'onContextMenu' | 'onKeyDown' | 'onDragStart' | 'onDragOver' | 'onDrop' | 'onDragEnd'
>) {
  const Icon = layer.instance ? Component : ICON[layer.kind]
  const reveal = useCallback(
    (element: HTMLLIElement | null) => {
      if (selected) element?.scrollIntoView({ block: 'nearest' })
    },
    [selected],
  )
  return (
    <li
      ref={reveal}
      role="treeitem"
      aria-label={layer.name}
      aria-selected={selected}
      aria-expanded={open ?? undefined}
      aria-level={depth + 1}
      data-layer={layer.key}
      tabIndex={tabStop ? 0 : -1}
      draggable={!renaming}
      className={cn(
        'group/layer focus-visible:ring-ring relative flex h-7 shrink-0 cursor-default items-center gap-1.5 rounded-md pr-1 text-[13px] outline-none [contain-intrinsic-size:auto_28px] [content-visibility:auto] focus-visible:ring-2 focus-visible:ring-inset',
        hovered && 'bg-muted',
        selected && 'bg-primary/15',
        layer.hidden && 'text-muted-foreground',
        drop === 'inside' && 'ring-primary ring-2 ring-inset',
      )}
      style={{ paddingLeft: 4 + depth * INDENT }}
      onClick={onPress}
      onDoubleClick={onRename}
      onPointerEnter={onHover}
      {...events}
    >
      {drop && drop !== 'inside' && (
        <span
          aria-hidden
          className={cn('bg-primary absolute right-0 h-0.5 rounded-full', drop === 'before' ? 'top-0' : 'bottom-0')}
          style={{ left: 4 + depth * INDENT }}
        />
      )}
      <span
        aria-hidden
        className="text-muted-foreground flex size-4 shrink-0 items-center justify-center"
        onClick={event => {
          if (open === null) return
          event.stopPropagation()
          onToggle()
        }}
      >
        {open !== null && <ChevronRight className={cn('size-3 transition-transform', open && 'rotate-90')} />}
      </span>
      <Icon
        aria-hidden
        className={cn('size-3.5 shrink-0', layer.instance ? 'text-primary' : 'text-muted-foreground')}
      />
      {renaming ? (
        <Input
          size="sm"
          autoFocus
          aria-label="Layer name"
          defaultValue={layer.name}
          className="h-6 flex-1 rounded-sm px-1"
          onFocus={event => event.currentTarget.select()}
          onClick={event => event.stopPropagation()}
          onBlur={event => onRenamed(event.currentTarget.value)}
          onKeyDown={event => {
            event.stopPropagation()
            if (event.key === 'Escape') event.currentTarget.value = layer.name
            if (event.key === 'Enter' || event.key === 'Escape') event.currentTarget.blur()
          }}
        />
      ) : (
        <span className="min-w-0 flex-1 truncate">{layer.name}</span>
      )}
      {!renaming && (
        <>
          <RowButton label={layer.locked ? 'Unlock' : 'Lock'} shown={layer.locked} onClick={onLock}>
            {layer.locked ? <Lock /> : <LockOpen />}
          </RowButton>
          <RowButton label={layer.hidden ? 'Show' : 'Hide'} shown={layer.hidden} onClick={onHide}>
            {layer.hidden ? <EyeOff /> : <Eye />}
          </RowButton>
        </>
      )}
    </li>
  )
}

function RowButton({
  label,
  shown,
  onClick,
  children,
}: {
  readonly label: string
  readonly shown: boolean
  readonly onClick: () => void
  readonly children: React.ReactNode
}) {
  return (
    <Button
      type="button"
      variant="ghost"
      size="icon-xs"
      aria-label={label}
      tabIndex={-1}
      className={cn(
        'text-muted-foreground hidden group-focus-within/layer:inline-flex group-hover/layer:inline-flex',
        shown && 'inline-flex',
      )}
      onClick={event => {
        event.stopPropagation()
        onClick()
      }}
      onDoubleClick={event => event.stopPropagation()}
    >
      {children}
    </Button>
  )
}
