import type { DesignPageId, DesignScreen, DesignScreenId } from '@watchtower/shared/schemas/design'
import { Maximize, Minus, Plus } from 'lucide-react'

import { Button } from '@/renderer/components/ui/button'
import { Tooltip, TooltipContent, TooltipTrigger } from '@/renderer/components/ui/tooltip'
import { cn } from '@/renderer/platform/lib/utils'

import { screenStatus } from './design-text'
import { ScreenFrame, ScreenImage } from './ScreenFrame'
import { StatusBadge } from './StatusBadge'
import { useCanvasCamera } from './use-canvas-camera'

export interface VersionPreview {
  readonly screenId: DesignScreenId
  readonly version: number
}

export function DesignCanvas({
  pageId,
  screens,
  screensUrl,
  selectedId,
  preview,
  onSelect,
}: {
  readonly pageId: DesignPageId
  readonly screens: readonly DesignScreen[]
  readonly screensUrl: string
  readonly selectedId: DesignScreenId | null
  readonly preview: VersionPreview | null
  readonly onSelect: (screenId: DesignScreenId | null) => void
}) {
  const { attachCanvas, attachWorld, nearIds, liveIds, zoomPercent, zoomIn, zoomOut, zoomToActual, fit, frame } =
    useCanvasCamera(pageId, screens)

  return (
    <div className="relative min-h-0 min-w-0 flex-1">
      <div
        ref={attachCanvas}
        role="application"
        aria-label="Canvas"
        tabIndex={0}
        className="bg-muted/30 absolute inset-0 touch-none overflow-hidden bg-[radial-gradient(color-mix(in_srgb,var(--foreground)_14%,transparent)_1px,transparent_1px)] outline-none"
        onPointerDown={event => {
          if (event.button === 0) onSelect(null)
        }}
      >
        <div ref={attachWorld} className="absolute top-0 left-0 origin-top-left">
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
                onOpen={() => frame(screen)}
              />
            ))}
        </div>
      </div>
      <div className="bg-popover absolute right-4 bottom-4 flex items-center rounded-lg border p-0.5 shadow-sm">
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
                onClick={zoomToActual}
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
        <CanvasButton label="Fit all screens" shortcut="Shift 1" onClick={fit}>
          <Maximize />
        </CanvasButton>
      </div>
    </div>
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
      className="absolute"
      style={{ left: screen.x, top: screen.y, width: screen.width, height: screen.height }}
      onPointerDown={event => {
        if (event.button === 0) event.stopPropagation()
      }}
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
      <div className="relative size-full overflow-hidden bg-white shadow-[0_0_0_1px_color-mix(in_srgb,var(--foreground)_12%,transparent)]">
        {previewVersion === null && <ScreenImage screensUrl={screensUrl} screen={screen} />}
        {(live || previewVersion !== null) && (
          <div className="absolute inset-0">
            <ScreenFrame screensUrl={screensUrl} screen={screen} version={previewVersion ?? screen.version} />
          </div>
        )}
      </div>
      <button
        type="button"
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
