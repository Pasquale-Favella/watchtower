import { clampResizableSize } from './resizable-math'

export interface SidebarWidthBounds {
  readonly minWidth: number
  readonly maxWidth: number
  /** Unless the content claims more. */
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

const CONTENT_CLAIM = '--sidebar-content-claim'

/** A ref for content that needs this width while mounted: the sidebar yields to it, down to its own minimum. */
export function claimContentWidth(width: number): (node: HTMLElement | null) => (() => void) | undefined {
  return node => {
    const wrapper = node?.closest<HTMLElement>('[data-slot="sidebar-wrapper"]')
    if (!wrapper) return undefined
    wrapper.style.setProperty(CONTENT_CLAIM, `${width}px`)
    return () => wrapper.style.removeProperty(CONTENT_CLAIM)
  }
}

export function withContentClaim<Bounds extends SidebarWidthBounds>(
  bounds: Bounds,
  sidebar: HTMLElement | null,
): Bounds {
  const claim = sidebar?.closest<HTMLElement>('[data-slot="sidebar-wrapper"]')?.style.getPropertyValue(CONTENT_CLAIM)
  return claim ? { ...bounds, minContentWidth: Number.parseFloat(claim) } : bounds
}

/** The same limits in CSS, so a narrow window squeezes the sidebar without losing the chosen width. */
export function sidebarWidthCss({
  width,
  minWidth,
  minContentWidth,
}: SidebarWidthBounds & Pick<SidebarResize, 'width'>): string {
  return `max(${minWidth}px, min(${width}px, 100vw - var(${CONTENT_CLAIM}, ${minContentWidth}px)))`
}
