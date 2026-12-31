import type { Hotkey } from '@tanstack/react-hotkeys'
import type { DesignId, DesignPageId, DesignScreen, DesignScreenId } from '@watchtower/shared/schemas/design'
import { Maximize, Minus, Plus, Ruler } from 'lucide-react'
import { memo, type Ref, useDeferredValue, useImperativeHandle, useMemo } from 'react'

import { Button } from '@/renderer/components/ui/button'
import { ContextMenu, ContextMenuTrigger } from '@/renderer/components/ui/context-menu'
import { Tooltip, TooltipContent, TooltipTrigger } from '@/renderer/components/ui/tooltip'
import { cn } from '@/renderer/platform/lib/utils'
import { displayShortcut } from '@/renderer/platform/shortcuts'

import { type Box, type Camera, type Direction, gapAbove, LABEL_HEIGHT, screenToward } from './camera.js'
import { screenStatus } from './design-text'
import { CanvasMenu } from './editor/CanvasMenu'
import { CanvasOverlay } from './editor/CanvasOverlay'
import { EditableScreen } from './editor/EditableScreen'
import { Rulers } from './editor/Rulers'
import { Toolbar } from './editor/Toolbar'
import { useCanvasTools, useScreenCopy } from './editor/use-editor'
import { useRulersShown } from './editor/use-rulers'
import { ScreenFrame, ScreenImage } from './ScreenFrame'
import { StatusBadge } from './StatusBadge'
import { useCanvasCamera, useZoomPercent, ZOOM_STEP } from './use-canvas-camera'

export interface VersionPreview {
  readonly screenId: DesignScreenId
  readonly version: number
}

export interface CanvasHandle {
  readonly pageId: DesignPageId
  readonly focus: () => void
  readonly frame: (box: Box) => void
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
  ref,
  designId,
  pageId,
  screens,
  screensUrl,
  selectedIds,
  preview,
  onSelect,
  onDeleteScreens,
  onMissingImages,
}: {
  readonly ref?: Ref<CanvasHandle>
  readonly designId: DesignId
  readonly pageId: DesignPageId
  readonly screens: readonly DesignScreen[]
  readonly screensUrl: string
  readonly selectedIds: readonly DesignScreenId[]
  readonly preview: VersionPreview | null
  readonly onSelect: (screenId: DesignScreenId | null) => void
  /** Keep it stable. */
  readonly onDeleteScreens: (screenIds: readonly DesignScreenId[]) => void
  readonly onMissingImages: (screenIds: readonly DesignScreenId[]) => void
}) {
  const canvas = useCanvasCamera({
    pageId,
    screens,
    onMissingImages,
    attachTools: useCanvasTools(designId, pageId, onDeleteScreens),
  })
  const { attachCanvas, attachWorld, bounds, liveIds, zoomBy, frame, focus } = canvas
  // Zooming out can bring hundreds of screens in at once, and the camera must not wait for them.
  const nearIds = useDeferredValue(canvas.nearIds)
  useImperativeHandle(ref, () => ({ pageId, focus, frame }), [pageId, focus, frame])
  const gaps = useMemo(() => new Map(screens.map(screen => [screen.id, gapAbove(screen, screens)])), [screens])
  const selected = selectedIds.length === 1 ? screens.find(({ id }) => id === selectedIds[0]) : undefined
  const rulers = useRulersShown()
  const place = { designId, pageId }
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
    else if (event.code === 'KeyR' && event.shiftKey && !command) rulers.toggle()
    else if (event.key === 'Enter' && selected) frame(selected)
    else if (event.key === 'Escape' && selectedIds.length > 0) onSelect(null)
    else return
    event.preventDefault()
  }

  return (
    <div className="@container/canvas relative min-h-0 min-w-0 flex-1">
      <ContextMenu>
        {/* Clipped, not hidden: focus could scroll a hidden overflow behind the camera's back. */}
        <ContextMenuTrigger
          ref={attachCanvas}
          role="application"
          aria-label="Canvas"
          aria-activedescendant={selected && nearIds.has(selected.id) ? elementId(selected.id) : undefined}
          tabIndex={0}
          className="bg-muted/30 focus-visible:ring-ring absolute inset-0 touch-none overflow-clip bg-[radial-gradient(color-mix(in_srgb,var(--foreground)_14%,transparent)_1px,transparent_1px)] outline-none focus-visible:ring-2 focus-visible:ring-inset data-grab:cursor-grab data-grab:**:cursor-grab data-pointer:ring-0!"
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
                  designId={designId}
                  screen={screen}
                  screensUrl={screensUrl}
                  gap={gaps.get(screen.id) ?? Infinity}
                  previewVersion={preview?.screenId === screen.id ? preview.version : null}
                  live={liveIds.has(screen.id)}
                  selected={selectedIds.includes(screen.id)}
                  onSelect={onSelect}
                />
              ))}
            {preview === null && <CanvasOverlay designId={designId} pageId={pageId} />}
          </div>
        </ContextMenuTrigger>
        <CanvasMenu place={place} onDeleteScreens={onDeleteScreens} />
      </ContextMenu>
      {rulers.shown && <Rulers pageId={pageId} />}
      <div className="pointer-events-none absolute inset-x-4 bottom-4 flex flex-wrap-reverse items-center justify-center gap-2 @min-[52rem]/canvas:grid @min-[52rem]/canvas:grid-cols-[1fr_auto_1fr]">
        <div
          // A mouse click gives the keyboard back to the canvas, so its keys and Space keep working.
          onClick={event => {
            if (event.detail > 0) focus()
          }}
          className="bg-popover pointer-events-auto flex items-center justify-self-start rounded-lg border p-0.5 shadow-sm"
        >
          <CanvasButton label="Zoom out" shortcut="-" onClick={zoomOut}>
            <Minus />
          </CanvasButton>
          <ZoomLabel pageId={pageId} fitted={canvas.fitted} onClick={canvas.zoomToActual} />
          <CanvasButton label="Zoom in" shortcut="=" onClick={zoomIn}>
            <Plus />
          </CanvasButton>
          <CanvasButton label="Fit all screens" shortcut="Shift+1" onClick={canvas.fit}>
            <Maximize />
          </CanvasButton>
          <CanvasButton label={rulers.shown ? 'Hide rulers' : 'Show rulers'} shortcut="Shift+R" onClick={rulers.toggle}>
            <Ruler />
          </CanvasButton>
        </div>
        <Toolbar place={place} onChosen={focus} />
      </div>
    </div>
  )
}

function ZoomLabel({
  pageId,
  fitted,
  onClick,
}: {
  readonly pageId: DesignPageId
  readonly fitted: Camera
  readonly onClick: () => void
}) {
  const percent = useZoomPercent(pageId, fitted)
  return (
    <Tooltip>
      <TooltipTrigger
        render={
          <Button
            type="button"
            variant="ghost"
            size="xs"
            className="w-12 tabular-nums"
            aria-label={`Zoom ${percent}%, show actual size`}
            onClick={onClick}
          />
        }
      >
        {percent}%
      </TooltipTrigger>
      <TooltipContent>Actual size</TooltipContent>
    </Tooltip>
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
  readonly shortcut: Hotkey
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
        {label} <span className="opacity-60">{displayShortcut(shortcut)}</span>
      </TooltipContent>
    </Tooltip>
  )
}

const CanvasScreen = memo(function CanvasScreen({
  designId,
  screen,
  screensUrl,
  gap,
  previewVersion,
  live,
  selected,
  onSelect,
}: {
  readonly designId: DesignId
  readonly screen: DesignScreen
  readonly screensUrl: string
  /** Free space above the screen, in page units. */
  readonly gap: number
  readonly previewVersion: number | null
  readonly live: boolean
  readonly selected: boolean
  readonly onSelect: (screenId: DesignScreenId) => void
}) {
  const { copy, live: editable, typing, attach, mount } = useScreenCopy(designId, screen.id)
  const edited = previewVersion === null ? copy : null
  return (
    <div
      data-screen={screen.id}
      className="absolute"
      style={{ left: screen.x, top: screen.y, width: screen.width, height: screen.height }}
    >
      <div
        // As tall as the space above allows, so a name that does not fit hides instead of covering another screen.
        className="[container-type:size] absolute bottom-full left-0 flex origin-bottom-left items-end in-data-overview:hidden"
        style={{
          width: `calc(${screen.width}px / var(--canvas-unit))`,
          height: Number.isFinite(gap)
            ? `min(${LABEL_HEIGHT}px, calc(${gap}px / var(--canvas-unit)))`
            : `${LABEL_HEIGHT}px`,
          transform: 'scale(var(--canvas-unit))',
        }}
      >
        <div className="hidden min-w-0 items-center gap-2 pb-1 [@container(min-width:3rem)_and_(min-height:19.5px)]:flex">
          <span
            // The button over the screen carries the name for assistive technology.
            aria-hidden
            data-screen-name
            className={cn(
              'pointer-events-auto min-w-0 cursor-move truncate text-xs outline-none',
              selected ? 'text-primary' : 'text-muted-foreground hover:text-foreground',
            )}
          >
            {screen.name}
          </span>
          <StatusBadge status={screenStatus(screen)} className="hidden shrink-0 @min-[9rem]:inline-flex" />
        </div>
      </div>
      <div className="relative size-full bg-white shadow-[0_0_0_1px_color-mix(in_srgb,var(--foreground)_12%,transparent)]">
        {/* Stays under the page, which is transparent until it has loaded. */}
        <ScreenImage screensUrl={screensUrl} screen={screen} />
        {(live || previewVersion !== null) && !(edited && editable) && (
          <div className="absolute inset-0">
            <ScreenFrame screensUrl={screensUrl} screen={screen} version={previewVersion ?? screen.version} />
          </div>
        )}
        {edited && (
          <EditableScreen
            key={edited.load}
            screensUrl={screensUrl}
            screen={screen}
            copy={edited}
            live={editable}
            typing={typing}
            onAttach={attach}
            onMount={mount}
          />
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
        className={cn('absolute inset-0 outline-none', !typing && 'pointer-events-auto')}
        style={{ cursor: 'inherit' }}
        onClick={() => onSelect(screen.id)}
      />
    </div>
  )
})
