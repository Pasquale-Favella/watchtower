import { ChevronLeft, ChevronRight, File, Plus, X } from 'lucide-react'
import { type KeyboardEvent, useRef, useState } from 'react'

import { Button } from '@/renderer/components/ui/button'
import { ContextMenu, ContextMenuTrigger } from '@/renderer/components/ui/context-menu'
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from '@/renderer/components/ui/dropdown-menu'
import { TextTooltip } from '@/renderer/components/ui/tooltip'
import { cn } from '@/renderer/platform/lib/utils'

import { surfacePanelId, surfaceTabId, useRightPanelContext } from './right-panel-context.js'
import type { RightPanelSurface } from './right-panel-state.js'
import { launcherEntries, surfaceTitle } from './surface-registry.js'
import { useActiveTabInView, useTabStripOverflow } from './use-right-panel-tab-strip.js'

/** The tab strip with its overflow scroll buttons and the add-tab menu, built from the registered surfaces. */
export function RightPanelTabs(): React.JSX.Element {
  const { controls, registry, idPrefix, close } = useRightPanelContext()
  const viewport = useRef<HTMLDivElement>(null)
  const buttons = useRef(new Map<RightPanelSurface, HTMLButtonElement>())
  const dragged = useRef<RightPanelSurface | null>(null)
  const [menuOpen, setMenuOpen] = useState(false)
  const [dismissedRequest, setDismissedRequest] = useState(controls.addMenuRequest)
  const launcherOpen = menuOpen || controls.addMenuRequest !== dismissedRequest

  const { overflow, measure } = useTabStripOverflow(viewport, controls.surfaces.length)
  useActiveTabInView(buttons, controls.active)

  const closeOne = (surface: RightPanelSurface) => close([surface])
  const keyDown = (event: KeyboardEvent<HTMLButtonElement>, surface: RightPanelSurface) => {
    const index = controls.surfaces.indexOf(surface)
    if (event.altKey && event.shiftKey && (event.key === 'ArrowLeft' || event.key === 'ArrowRight')) {
      event.preventDefault()
      controls.move(surface, event.key === 'ArrowLeft' ? -1 : 1)
      return
    }
    let next = index
    if (event.key === 'ArrowLeft') next = (index - 1 + controls.surfaces.length) % controls.surfaces.length
    else if (event.key === 'ArrowRight') next = (index + 1) % controls.surfaces.length
    else if (event.key === 'Home') next = 0
    else if (event.key === 'End') next = controls.surfaces.length - 1
    else if (event.key === 'Delete') {
      event.preventDefault()
      closeOne(surface)
      return
    } else return
    event.preventDefault()
    const target = controls.surfaces[next]
    if (!target) return
    controls.activate(target)
    buttons.current.get(target)?.focus()
  }

  return (
    <div data-slot="right-panel-tabs" className="flex min-w-0 flex-1 items-center gap-0.5">
      {overflow.left && (
        <Button
          variant="ghost"
          size="icon-xs"
          aria-label="Scroll tabs left"
          onClick={() => viewport.current?.scrollBy({ left: -180, behavior: 'smooth' })}
        >
          <ChevronLeft />
        </Button>
      )}
      <div
        ref={viewport}
        role="tablist"
        aria-label="Panel tabs"
        data-slot="right-panel-tab-list"
        onScroll={measure}
        className="flex min-w-0 flex-1 [scrollbar-width:none] gap-0.5 overflow-x-auto"
        onWheel={event => {
          if (event.deltaY && viewport.current && viewport.current.scrollWidth > viewport.current.clientWidth)
            viewport.current.scrollLeft += event.deltaY
        }}
      >
        {controls.surfaces.map((surface, index) => {
          const definition = registry.definitionFor(surface)
          const title = surfaceTitle(registry, surface)
          const selected = controls.active === surface
          const Icon = definition?.icon ?? File
          return (
            <ContextMenu key={surface}>
              <ContextMenuTrigger
                render={
                  <div
                    data-slot="right-panel-tab"
                    data-selected={selected || undefined}
                    className={cn(
                      'group/tab border-border/70 flex h-8 max-w-48 min-w-20 shrink-0 items-center rounded-md border border-transparent',
                      selected
                        ? 'bg-muted text-foreground border-border/70'
                        : 'text-muted-foreground hover:bg-muted/60',
                    )}
                  />
                }
                draggable
                onDragStart={event => {
                  dragged.current = surface
                  event.dataTransfer.effectAllowed = 'move'
                  event.dataTransfer.setData('text/plain', surface)
                }}
                onDragEnd={() => {
                  dragged.current = null
                }}
                onDragOver={event => {
                  if (dragged.current) {
                    event.preventDefault()
                    event.dataTransfer.dropEffect = 'move'
                  }
                }}
                onDrop={event => {
                  event.preventDefault()
                  if (dragged.current) controls.moveTo(dragged.current, index)
                  dragged.current = null
                }}
              >
                <TextTooltip
                  label={title}
                  trigger={
                    <button
                      type="button"
                      role="tab"
                      id={surfaceTabId(idPrefix, surface)}
                      aria-controls={surfacePanelId(idPrefix, surface)}
                      aria-selected={selected}
                      tabIndex={selected ? 0 : -1}
                      ref={element => {
                        if (element) buttons.current.set(surface, element)
                        else buttons.current.delete(surface)
                      }}
                      onClick={() => controls.activate(surface)}
                      onKeyDown={event => keyDown(event, surface)}
                      aria-label={definition?.tabAccessibleName?.(surface, title)}
                      onMouseDown={event => {
                        if (event.button === 1) event.preventDefault()
                      }}
                      onAuxClick={event => {
                        if (event.button === 1) {
                          event.preventDefault()
                          closeOne(surface)
                        }
                      }}
                      className="focus-visible:ring-ring flex h-full min-w-0 flex-1 items-center gap-1.5 rounded-sm px-2 text-xs outline-none focus-visible:ring-2 focus-visible:ring-inset"
                    >
                      <Icon aria-hidden="true" className="size-3.5 shrink-0" />
                      {definition?.tabLabel?.(surface, title) ?? <span className="truncate">{title}</span>}
                    </button>
                  }
                />
                <button
                  type="button"
                  aria-label={`Close ${title}`}
                  tabIndex={-1}
                  onClick={() => closeOne(surface)}
                  className="hover:bg-background focus-visible:ring-ring mr-1 inline-flex size-5 shrink-0 items-center justify-center rounded opacity-0 outline-none group-focus-within/tab:opacity-100 group-hover/tab:opacity-100 focus-visible:ring-2"
                >
                  <X className="size-3" />
                </button>
              </ContextMenuTrigger>
              <DropdownMenuContent className="w-44">
                {definition?.menuItems?.(surface)}
                <DropdownMenuItem onClick={() => closeOne(surface)}>Close</DropdownMenuItem>
                <DropdownMenuItem
                  disabled={controls.surfaces.length < 2}
                  onClick={() =>
                    close(
                      controls.surfaces.filter(item => item !== surface),
                      surface,
                    )
                  }
                >
                  Close others
                </DropdownMenuItem>
                <DropdownMenuItem
                  disabled={index === controls.surfaces.length - 1}
                  onClick={() => close(controls.surfaces.slice(index + 1))}
                >
                  Close to the right
                </DropdownMenuItem>
                <DropdownMenuItem onClick={() => close(controls.surfaces)}>Close all</DropdownMenuItem>
                <DropdownMenuSeparator />
                <DropdownMenuItem disabled={index === 0} onClick={() => controls.move(surface, -1)}>
                  Move left
                </DropdownMenuItem>
                <DropdownMenuItem
                  disabled={index === controls.surfaces.length - 1}
                  onClick={() => controls.move(surface, 1)}
                >
                  Move right
                </DropdownMenuItem>
              </DropdownMenuContent>
            </ContextMenu>
          )
        })}
      </div>
      {overflow.right && (
        <Button
          variant="ghost"
          size="icon-xs"
          aria-label="Scroll tabs right"
          onClick={() => viewport.current?.scrollBy({ left: 180, behavior: 'smooth' })}
        >
          <ChevronRight />
        </Button>
      )}
      <DropdownMenu
        open={launcherOpen}
        onOpenChange={open => {
          setMenuOpen(open)
          if (!open) setDismissedRequest(controls.addMenuRequest)
        }}
      >
        <DropdownMenuTrigger render={<Button variant="ghost" size="icon-xs" aria-label="Add panel tab" />}>
          <Plus />
        </DropdownMenuTrigger>
        <DropdownMenuContent align="end" className="w-64">
          {launcherEntries(registry).map(entry => (
            <TextTooltip
              key={entry.kind}
              label={entry.hint}
              trigger={
                <DropdownMenuItem disabled={!entry.onAdd} onClick={entry.onAdd}>
                  <entry.icon />
                  {entry.label}
                </DropdownMenuItem>
              }
            />
          ))}
        </DropdownMenuContent>
      </DropdownMenu>
    </div>
  )
}
