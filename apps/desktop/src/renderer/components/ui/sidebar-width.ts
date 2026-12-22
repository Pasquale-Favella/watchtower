import { clampResizableSize } from './resizable-math'

export interface SidebarWidthBounds {
  readonly minWidth: number
  readonly maxWidth: number
  readonly minContentWidth: number
}

export interface SidebarResize extends SidebarWidthBounds {
  readonly width: number
  readonly defaultWidth: number
  /** Called once per finished drag, never while the pointer moves. */
  readonly onWidthChange: (width: number) => void
}

export function clampSidebarWidth(bounds: SidebarWidthBounds, width: number, viewportWidth: number): number {
  const available = Math.max(bounds.minWidth, viewportWidth - bounds.minContentWidth)
  return clampResizableSize(width, bounds.minWidth, Math.min(bounds.maxWidth, available))
}

/** The same limits in CSS, so a narrow window squeezes the sidebar without losing the chosen width. */
export function sidebarWidthCss({
  width,
  minWidth,
  minContentWidth,
}: SidebarWidthBounds & Pick<SidebarResize, 'width'>): string {
  return `max(${minWidth}px, min(${width}px, 100vw - ${minContentWidth}px))`
}
