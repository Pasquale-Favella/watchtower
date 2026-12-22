import { type KeyboardEvent, type MouseEvent, type PointerEvent as ReactPointerEvent, useRef } from 'react'

import { dragResizeTarget, keyboardResizeTarget, type ResizableEdge } from './resizable-math'
import { clampSidebarWidth, type SidebarResize, withContentClaim } from './sidebar-width'

const DRAG_THRESHOLD_PX = 4
const DOUBLE_CLICK_MS = 250
const KEYBOARD_STEP_PX = 16

function sidebarOf(rail: HTMLElement): HTMLElement | null {
  return rail.closest<HTMLElement>('[data-slot="sidebar"]')
}

function railEdge(sidebar: HTMLElement | null): ResizableEdge {
  return sidebar?.dataset.side === 'right' ? 'start' : 'end'
}

/** A drag sizes the two sidebar boxes directly: a render or a new inherited CSS variable per move would lag. */
export function useSidebarRail(resize: SidebarResize | null, toggleSidebar: () => void) {
  const dragged = useRef(false)
  const pendingToggle = useRef<number | undefined>(undefined)

  const onPointerDown = (event: ReactPointerEvent<HTMLButtonElement>) => {
    window.clearTimeout(pendingToggle.current)
    dragged.current = false
    const rail = event.currentTarget
    const sidebar = sidebarOf(rail)
    if (!resize || !sidebar || event.button !== 0) return
    event.preventDefault()
    const boxes = sidebar.querySelectorAll<HTMLElement>(
      ':scope > [data-slot="sidebar-gap"], :scope > [data-slot="sidebar-container"]',
    )
    const edge = railEdge(sidebar)
    const startX = event.clientX
    const bounds = withContentClaim(resize, sidebar)
    const startWidth = clampSidebarWidth(bounds, resize.width, window.innerWidth)
    let width = startWidth
    rail.setPointerCapture(event.pointerId)

    const move = (moveEvent: PointerEvent) => {
      if (!dragged.current && Math.abs(moveEvent.clientX - startX) < DRAG_THRESHOLD_PX) return
      dragged.current = true
      sidebar.dataset.resizing = 'true'
      width = clampSidebarWidth(
        bounds,
        dragResizeTarget(startWidth, startX, moveEvent.clientX, edge),
        window.innerWidth,
      )
      for (const box of boxes) box.style.width = `${width}px`
    }
    const stop = () => {
      rail.removeEventListener('pointermove', move)
      rail.removeEventListener('pointerup', finish)
      rail.removeEventListener('pointercancel', stop)
      delete sidebar.dataset.resizing
      for (const box of boxes) box.style.removeProperty('width')
    }
    const finish = () => {
      stop()
      if (width !== startWidth) resize.onWidthChange(width)
    }
    rail.addEventListener('pointermove', move)
    rail.addEventListener('pointerup', finish)
    rail.addEventListener('pointercancel', stop)
  }

  const onClick = (event: MouseEvent<HTMLButtonElement>) => {
    // Enter and Space also click, with no pointer behind them.
    const byPointer = event.detail > 0
    if (!resize || !byPointer) {
      toggleSidebar()
      return
    }
    if (dragged.current || event.detail > 1) return
    pendingToggle.current = window.setTimeout(toggleSidebar, DOUBLE_CLICK_MS)
  }

  const onDoubleClick = () => {
    window.clearTimeout(pendingToggle.current)
    if (resize && !dragged.current) resize.onWidthChange(resize.defaultWidth)
  }

  const onKeyDown = (event: KeyboardEvent<HTMLButtonElement>) => {
    if (!resize) return
    const sidebar = sidebarOf(event.currentTarget)
    const bounds = withContentClaim(resize, sidebar)
    const target = keyboardResizeTarget(event.key, clampSidebarWidth(bounds, resize.width, window.innerWidth), {
      orientation: 'horizontal',
      edge: railEdge(sidebar),
      step: KEYBOARD_STEP_PX,
      minSize: resize.minWidth,
      maxSize: resize.maxWidth,
    })
    if (target === null) return
    event.preventDefault()
    resize.onWidthChange(clampSidebarWidth(bounds, target, window.innerWidth))
  }

  return { onPointerDown, onClick, onDoubleClick, onKeyDown }
}
