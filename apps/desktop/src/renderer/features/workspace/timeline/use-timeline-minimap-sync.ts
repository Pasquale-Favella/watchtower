import type { LegendListRef } from '@legendapp/list/react'
import { useEffect, useLayoutEffect } from 'react'

/**
 * Re-measures the minimap whenever the timeline viewport scrolls or resizes. Measurements are coalesced to one per
 * animation frame, and the first one runs as soon as the rail is enabled.
 */
export function useMinimapViewportSync(enabled: boolean, list: () => LegendListRef | null, refresh: () => void): void {
  useLayoutEffect(() => {
    if (!enabled) return
    const viewport = list()?.getScrollableNode()
    if (!viewport) return
    let frame = 0
    const schedule = () => {
      if (frame) return
      frame = requestAnimationFrame(() => {
        frame = 0
        refresh()
      })
    }
    schedule()
    viewport.addEventListener('scroll', schedule, { passive: true })
    const observer = new ResizeObserver(schedule)
    observer.observe(viewport)
    const content = viewport.firstElementChild
    if (content) observer.observe(content)
    return () => {
      cancelAnimationFrame(frame)
      viewport.removeEventListener('scroll', schedule)
      observer.disconnect()
    }
  }, [enabled, list, refresh])
}

/** While a drag that began outside the rail is in progress, the pointer release or a window blur ends it. */
export function useMinimapDragRelease(dragging: boolean, onRelease: () => void): void {
  useEffect(() => {
    if (!dragging) return
    window.addEventListener('pointerup', onRelease)
    window.addEventListener('blur', onRelease)
    return () => {
      window.removeEventListener('pointerup', onRelease)
      window.removeEventListener('blur', onRelease)
    }
  }, [dragging, onRelease])
}
