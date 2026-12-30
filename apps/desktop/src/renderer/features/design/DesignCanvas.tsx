import type { DesignPageId, DesignScreen, DesignScreenId } from '@watchtower/shared/schemas/design'
import { Maximize, Minus, Plus } from 'lucide-react'

import { Button } from '@/renderer/components/ui/button'
import { Tooltip, TooltipContent, TooltipTrigger } from '@/renderer/components/ui/tooltip'
import { cn } from '@/renderer/platform/lib/utils'

import { type Box, type Direction, screenToward } from './camera.js'
import { screenStatus } from './design-text'
import { ScreenFrame, ScreenImage } from './ScreenFrame'
import { StatusBadge } from './StatusBadge'
import { useCanvasCamera, ZOOM_STEP } from './use-canvas-camera'

export interface VersionPreview {
  readonly screenId: DesignScreenId
  readonly version: number
}

const ARROWS: Readonly<Record<string, Direction>> = {
  ArrowLeft: { x: -1, y: 0 },
  ArrowRight: { x: 1, y: 0 },
  ArrowUp: { x: 0, y: -1 },
  ArrowDown: { x: 0, y: 1 },
}
const PAN_STEP = 80
const PAN_STEP_FAST = 320

const elementId = (screenId: DesignScreenId) => `design-screen-${screenId}`

export function DesignCanvas({
  pageId,
  screens,
  screensUrl,
  selectedId,
  preview,
  covered,
  onSelect,
  onMissingImages,
}: {
  readonly pageId: DesignPageId
  readonly screens: readonly DesignScreen[]
  readonly screensUrl: string
  readonly selectedId: DesignScreenId | null
  readonly preview: VersionPreview | null
  /** Pixels at the right edge that a panel covers. */
  readonly covered: number
  readonly onSelect: (screenId: DesignScreenId | null) => void
  readonly onMissingImages: (screenIds: readonly DesignScreenId[]) => void
}) {
  const canvas = useCanvasCamera({ pageId, screens, covered, onMissingImages })
  const { attachCanvas, attachWorld, bounds, nearIds, liveIds, zoomPercent, zoomBy } = canvas
  const selected = screens.find(screen => screen.id === selectedId)
  const zoomIn = () => zoomBy(ZOOM_STEP)
  const zoomOut = () => zoomBy(1 / ZOOM_STEP)

  const onArrow = (direction: Direction, event: React.KeyboardEvent) => {
    if (!event.altKey) {
      const step = event.shiftKey ? PAN_STEP_FAST : PAN_STEP
      canvas.pan(-direction.x * step, -direction.y * step)
      return
    }
    const next = selected ? screenToward(screens, selected, direction) : canvas.nearestToMiddle()
    if (!next) return
    onSelect(next.id)
    canvas.reveal(next)
  }
  const onKeyDown = (event: React.KeyboardEvent) => {
    const command = event.ctrlKey || event.metaKey
    const arrow = ARROWS[event.key]
    if (arrow) onArrow(arrow, event)
    else if (event.key === '+' || event.key === '=') zoomIn()
    else if (event.key === '-' || event.key === '_') zoomOut()
    else if (event.key === '0' && command) canvas.zoomToActual()
    else if (event.code === 'Digit1' && event.shiftKey) canvas.fit()
    else if (event.key === 'Enter' && selected) canvas.frame(selected)
    else if (event.key === 'Escape' && selected) onSelect(null)
    else return
    event.preventDefault()
  }

  return (
    <div className="relative min-h-0 min-w-0 flex-1">
      {/* Clipped, not hidden: focus could scroll a hidden overflow behind the camera's back. */}
      <div
        ref={attachCanvas}
        role="application"
        aria-label="Canvas"
        aria-activedescendant={selected && nearIds.has(selected.id) ? elementId(selected.id) : undefined}
        tabIndex={0}
        className="bg-muted/30 focus-visible:ring-ring absolute inset-0 touch-none overflow-clip bg-[radial-gradient(color-mix(in_srgb,var(--foreground)_14%,transparent)_1px,transparent_1px)] outline-none focus-visible:ring-2 focus-visible:ring-inset"
        onKeyDown={onKeyDown}
        onClick={event => {
          if (event.target === event.currentTarget) onSelect(null)
        }}
      >
        <div ref={attachWorld} className="pointer-events-none absolute top-0 left-0 origin-top-left">
          {bounds && <Paper bounds={bounds} />}
          {screens
            .filter(screen => nearIds.has(screen.id))
            .map(screen => (
              <CanvasScreen
                key={screen.id}
                screen={screen}
                screensUrl={screensUrl}
                previewVersion={preview?.screenId === screen.id ? preview.version : null}
                live={liveIds.has(screen.id)}
                selected={screen.id === selectedId}
                onSelect={() => onSelect(screen.id)}
                onOpen={() => canvas.frame(screen)}
              />
            ))}
        </div>
      </div>
      <div className="bg-popover absolute bottom-4 left-4 flex items-center rounded-lg border p-0.5 shadow-sm">
        <CanvasButton label="Zoom out" shortcut="-" onClick={zoomOut}>
          <Minus />
        </CanvasButton>
        <Tooltip>
          <TooltipTrigger
            render={
              <Button
                type="button"
                variant="ghost"
                size="xs"
                className="w-12 tabular-nums"
                aria-label={`Zoom ${zoomPercent}%, show actual size`}
                onClick={canvas.zoomToActual}
              />
            }
          >
            {zoomPercent}%
          </TooltipTrigger>
          <TooltipContent>Actual size</TooltipContent>
        </Tooltip>
        <CanvasButton label="Zoom in" shortcut="+" onClick={zoomIn}>
          <Plus />
        </CanvasButton>
        <CanvasButton label="Fit all screens" shortcut="Shift 1" onClick={canvas.fit}>
          <Maximize />
        </CanvasButton>
      </div>
    </div>
  )
}

/**
 * Gives the browser one layer that already covers every screen. Without it each screen gets a layer of its own, and
 * panning a thousand of them drops frames.
 */
function Paper({ bounds }: { readonly bounds: Box }) {
  return (
    <div
      aria-hidden
      className="absolute bg-[rgb(0_0_0/0.004)]"
      style={{ left: bounds.x, top: bounds.y, width: bounds.width, height: bounds.height }}
    />
  )
}

function CanvasButton({
  label,
  shortcut,
  onClick,
  children,
}: {
  readonly label: string
  readonly shortcut: string
  readonly onClick: () => void
  readonly children: React.ReactNode
}) {
  return (
    <Tooltip>
      <TooltipTrigger
        render={
          <Button type="button" variant="ghost" size="icon-xs" aria-label={label} onClick={onClick}>
            {children}
          </Button>
        }
      />
      <TooltipContent>
        {label} <span className="opacity-60">{shortcut}</span>
      </TooltipContent>
    </Tooltip>
  )
}

function CanvasScreen({
  screen,
  screensUrl,
  previewVersion,
  live,
  selected,
  onSelect,
  onOpen,
}: {
  readonly screen: DesignScreen
  readonly screensUrl: string
  readonly previewVersion: number | null
  readonly live: boolean
  readonly selected: boolean
  readonly onSelect: () => void
  readonly onOpen: () => void
}) {
  return (
    <div
      data-screen={screen.id}
      className="pointer-events-auto absolute"
      style={{ left: screen.x, top: screen.y, width: screen.width, height: screen.height }}
    >
      <div
        className="@container absolute bottom-full left-0 origin-bottom-left in-data-overview:hidden"
        style={{ width: `calc(${screen.width}px / var(--canvas-unit))`, transform: 'scale(var(--canvas-unit))' }}
      >
        <div className="hidden items-center gap-2 pb-2 @min-[3rem]:flex">
          <span className={cn('min-w-0 truncate text-xs', selected ? 'text-primary' : 'text-muted-foreground')}>
            {screen.name}
          </span>
          <StatusBadge status={screenStatus(screen)} className="hidden shrink-0 @min-[9rem]:inline-flex" />
        </div>
      </div>
      <div className="relative size-full bg-white shadow-[0_0_0_1px_color-mix(in_srgb,var(--foreground)_12%,transparent)]">
        {previewVersion === null && <ScreenImage screensUrl={screensUrl} screen={screen} />}
        {(live || previewVersion !== null) && (
          <div className="absolute inset-0">
            <ScreenFrame screensUrl={screensUrl} screen={screen} version={previewVersion ?? screen.version} />
          </div>
        )}
      </div>
      <button
        id={elementId(screen.id)}
        type="button"
        // The canvas keeps the focus, because a screen leaves the page when it is panned away.
        tabIndex={-1}
        onMouseDown={event => event.preventDefault()}
        aria-label={`Select ${screen.name}`}
        aria-pressed={selected}
        className="absolute inset-0 cursor-default outline-none"
        style={{ boxShadow: selected ? '0 0 0 calc(2px * var(--canvas-unit)) var(--primary)' : undefined }}
        onClick={onSelect}
        onDoubleClick={onOpen}
      />
    </div>
  )
}
