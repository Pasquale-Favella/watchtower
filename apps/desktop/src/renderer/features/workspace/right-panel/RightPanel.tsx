import type * as React from 'react'
import { Fragment, useId, useMemo, useRef, useState } from 'react'

import { Button } from '@/renderer/components/ui/button'
import { ResizableHandle, ResizablePanel } from '@/renderer/components/ui/resizable'
import { Sheet, SheetContent, SheetTitle } from '@/renderer/components/ui/sheet'
import { claimContentWidth } from '@/renderer/components/ui/sidebar-width'
import { TextTooltip, Tooltip, TooltipContent, TooltipTrigger } from '@/renderer/components/ui/tooltip'
import { dismissErrorToast, showErrorToast } from '@/renderer/platform/lib/error-toast.js'
import { cn } from '@/renderer/platform/lib/utils'

import { closePanelSurfaces, closeSurfacesToastId } from './close-panel-surfaces.js'
import {
  RightPanelContext,
  type RightPanelContextValue,
  surfacePanelId,
  surfaceTabId,
  useRightPanelContext,
} from './right-panel-context.js'
import {
  browserStorage,
  clampRightPanelWidth,
  readRightPanelWidth,
  RIGHT_PANEL_CHAT_RESERVE,
  RIGHT_PANEL_DEFAULT_WIDTH,
  RIGHT_PANEL_MIN_WIDTH,
  type RightPanelSurface,
  writeRightPanelWidth,
} from './right-panel-state.js'
import {
  confirmSurfaceClose,
  createSurfaceRegistry,
  launcherEntries,
  releaseSurface,
  type RightPanelSurfaceDefinition,
} from './surface-registry.js'
import type { RightPanelControls } from './use-right-panel.js'
import { usePanelCloseShortcut, useWideViewport } from './use-right-panel-sync.js'

export { RightPanelTabs as Tabs } from './RightPanelTabs.js'

/** A visited surface stays mounted while hidden. */
export function Root({
  controls,
  surfaces,
  children,
}: {
  readonly controls: RightPanelControls
  readonly surfaces: ReadonlyArray<RightPanelSurfaceDefinition>
  readonly children: React.ReactNode
}): React.JSX.Element {
  const registry = useMemo(() => createSurfaceRegistry(surfaces), [surfaces])
  const idPrefix = useId()
  const [mounted, setMounted] = useState<ReadonlySet<RightPanelSurface>>(() => new Set())
  const active = controls.active
  if (controls.open && active && !mounted.has(active)) setMounted(previous => new Set([...previous, active]))
  const closing = useRef(false)

  const context = useMemo<RightPanelContextValue>(() => {
    const closeSurfaces = async (targets: ReadonlyArray<RightPanelSurface>, activate?: RightPanelSurface) => {
      if (closing.current) return
      closing.current = true
      const toastId = closeSurfacesToastId(targets)
      let closed = false
      try {
        closed = await closePanelSurfaces(targets, {
          confirm: surface => confirmSurfaceClose(registry, surface),
          release: surface => releaseSurface(registry, surface),
          remove: controls.closeSurface,
        })
        if (closed) dismissErrorToast(toastId)
      } catch {
        showErrorToast(toastId, "Couldn't close tab", 'Could not close the panel tab. Try again.')
      }
      if (closed && activate) controls.activate(activate)
      closing.current = false
    }
    return {
      controls,
      registry,
      idPrefix,
      mounted,
      close: (targets, activate) => {
        void closeSurfaces(targets, activate)
      },
    }
  }, [controls, idPrefix, mounted, registry])

  usePanelCloseShortcut(controls.open, () => {
    if (controls.active) context.close([controls.active])
    else controls.setOpen(false)
  })

  return (
    <RightPanelContext value={context}>
      {children}
      {registry.definitions.map(definition =>
        definition.overlay ? <Fragment key={definition.kinds.join(' ')}>{definition.overlay}</Fragment> : null,
      )}
    </RightPanelContext>
  )
}

/** The sidebar gives up width before the panel shrinks below its default beside the chat. */
const claimPanelWidth = claimContentWidth(RIGHT_PANEL_CHAT_RESERVE + RIGHT_PANEL_DEFAULT_WIDTH)

export function Frame({ children }: { readonly children: React.ReactNode }): React.JSX.Element {
  const { controls } = useRightPanelContext()
  const wide = useWideViewport()
  const content = (
    <div
      ref={wide && controls.open && !controls.maximized ? claimPanelWidth : undefined}
      className="flex min-h-0 min-w-0 flex-1 flex-col"
      data-slot="workspace-panel-content"
    >
      {children}
    </div>
  )
  if (!wide)
    return (
      <Sheet open={controls.open} onOpenChange={controls.setOpen}>
        <SheetContent
          side="right"
          showCloseButton={false}
          className="[&_[data-slot=right-panel-header]]:titlebar-row w-(--panel-width) gap-0 p-0 [--panel-width:min(760px,95vw)] [--titlebar-gutter:0.375rem] [--titlebar-row-start:calc(100vw-var(--panel-width))] sm:max-w-none"
        >
          <SheetTitle className="sr-only">Right panel</SheetTitle>
          {content}
        </SheetContent>
      </Sheet>
    )
  return (
    <InlineFrame open={controls.open} maximized={controls.maximized}>
      {content}
    </InlineFrame>
  )
}

/** Measured when the user resizes, not on every render. */
function clampPanelWidth(width: number, panel: HTMLElement): number {
  return clampRightPanelWidth(width, window.innerWidth, panel.parentElement?.clientWidth ?? window.innerWidth)
}

function InlineFrame({
  children,
  open,
  maximized,
}: {
  readonly children: React.ReactNode
  readonly open: boolean
  readonly maximized: boolean
}): React.JSX.Element {
  const [width, setWidth] = useState(() => readRightPanelWidth(browserStorage()))
  return (
    <ResizablePanel
      render={<aside />}
      aria-label="Right panel"
      data-slot="workspace-right-panel"
      data-maximized={maximized || undefined}
      size={width}
      minSize={RIGHT_PANEL_MIN_WIDTH}
      clampSize={clampPanelWidth}
      disabled={maximized}
      onSizeChange={next => {
        setWidth(next)
        writeRightPanelWidth(browserStorage(), next)
      }}
      className={cn(
        'border-border bg-background h-full min-h-0 flex-col border-l',
        maximized ? 'min-w-0 flex-1' : 'shrink-0',
      )}
      style={{
        display: open ? 'flex' : 'none',
        ...(maximized ? {} : { maxWidth: 'min(70vw, calc(100% - 360px))' }),
      }}
    >
      <ResizableHandle aria-label="Resize right panel" />
      {children}
    </ResizablePanel>
  )
}

export function Header({ className, ...props }: React.ComponentProps<'header'>): React.JSX.Element {
  return (
    <header
      data-slot="right-panel-header"
      className={cn('border-border flex h-11 shrink-0 items-center gap-1 border-b px-1.5', className)}
      {...props}
    />
  )
}

export function Actions({ className, ...props }: React.ComponentProps<'div'>): React.JSX.Element {
  return (
    <div
      data-slot="right-panel-actions"
      className={cn('ml-auto flex shrink-0 items-center gap-0.5', className)}
      {...props}
    />
  )
}

export function Action({
  label,
  onClick,
  children,
}: {
  readonly label: string
  readonly onClick: () => void
  readonly children: React.ReactNode
}): React.JSX.Element {
  return (
    <Tooltip>
      <TooltipTrigger
        render={
          <Button variant="ghost" size="icon-xs" aria-label={label} data-slot="right-panel-action" onClick={onClick} />
        }
      >
        {children}
      </TooltipTrigger>
      <TooltipContent side="bottom">{label}</TooltipContent>
    </Tooltip>
  )
}

export function Launcher(): React.ReactNode {
  const { controls, registry } = useRightPanelContext()
  if (controls.surfaces.length > 0) return null
  return (
    <div
      data-slot="right-panel-launcher"
      className="flex min-h-0 flex-1 flex-col items-center justify-center gap-4 p-6"
    >
      <p className="text-muted-foreground text-sm">Open a panel</p>
      <div className="grid w-full max-w-64 grid-cols-2 gap-2">
        {launcherEntries(registry).map(entry => (
          <TextTooltip
            key={entry.kind}
            label={entry.hint}
            trigger={
              <Button
                variant="outline"
                className="h-16 flex-col gap-2 text-xs"
                data-slot="right-panel-launcher-item"
                disabled={!entry.onAdd}
                onClick={entry.onAdd}
              >
                <entry.icon />
                {entry.label}
              </Button>
            }
          />
        ))}
      </div>
    </div>
  )
}

export function Surfaces(): React.JSX.Element {
  const { controls, registry, mounted } = useRightPanelContext()
  return (
    <>
      {controls.surfaces
        .filter(surface => mounted.has(surface))
        .map(surface => (
          <Surface key={surface} surface={surface}>
            {visible => registry.definitionFor(surface)?.render(surface, visible) ?? null}
          </Surface>
        ))}
    </>
  )
}

/** Hidden panels stay mounted and inert. */
export function Surface({
  surface,
  className,
  children,
}: {
  readonly surface: RightPanelSurface
  readonly className?: string | undefined
  readonly children: React.ReactNode | ((visible: boolean) => React.ReactNode)
}): React.JSX.Element {
  const { controls, idPrefix } = useRightPanelContext()
  const visible = controls.open && controls.active === surface
  return (
    <div
      role="tabpanel"
      data-slot="right-panel-surface"
      id={surfacePanelId(idPrefix, surface)}
      aria-labelledby={surfaceTabId(idPrefix, surface)}
      inert={!visible}
      style={{ display: visible ? 'flex' : 'none' }}
      className={cn('min-h-0 min-w-0 flex-1 flex-col', className)}
    >
      {typeof children === 'function' ? children(visible) : children}
    </div>
  )
}
