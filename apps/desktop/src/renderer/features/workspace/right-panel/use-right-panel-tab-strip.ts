import { type Dispatch, type RefObject, type SetStateAction, useEffect, useState } from 'react'

import type { RightPanelSurface } from './right-panel-state.js'

export interface TabStripOverflow {
  readonly left: boolean
  readonly right: boolean
}

const NO_OVERFLOW: TabStripOverflow = { left: false, right: false }

function readOverflow(element: HTMLElement): TabStripOverflow {
  return {
    left: element.scrollLeft > 1,
    right: element.scrollLeft + element.clientWidth < element.scrollWidth - 1,
  }
}

function measureOverflow(element: HTMLElement | null, setOverflow: Dispatch<SetStateAction<TabStripOverflow>>): void {
  if (!element) return
  const next = readOverflow(element)
  setOverflow(previous => (previous.left === next.left && previous.right === next.right ? previous : next))
}

/** Call `measure` on every scroll of the strip; resizes and tab count changes are tracked here. */
export function useTabStripOverflow(viewport: RefObject<HTMLDivElement | null>, tabCount: number) {
  const [overflow, setOverflow] = useState<TabStripOverflow>(NO_OVERFLOW)
  useEffect(() => {
    const element = viewport.current
    if (!element) return
    const measure = () => measureOverflow(element, setOverflow)
    const frame = requestAnimationFrame(measure)
    const observer = new ResizeObserver(measure)
    observer.observe(element)
    for (const child of element.children) observer.observe(child)
    return () => {
      cancelAnimationFrame(frame)
      observer.disconnect()
    }
  }, [viewport, tabCount])
  return { overflow, measure: () => measureOverflow(viewport.current, setOverflow) }
}

function scrollTabIntoView(
  buttons: ReadonlyMap<RightPanelSurface, HTMLButtonElement>,
  active: RightPanelSurface | null,
): void {
  if (active) buttons.get(active)?.scrollIntoView({ block: 'nearest', inline: 'nearest' })
}

export function useActiveTabInView(
  buttons: RefObject<ReadonlyMap<RightPanelSurface, HTMLButtonElement>>,
  active: RightPanelSurface | null,
): void {
  useEffect(() => {
    scrollTabIntoView(buttons.current, active)
  }, [buttons, active])
}
