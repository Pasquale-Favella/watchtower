export type TimelinePageDirection = 'up' | 'down'

export interface ScrollGeometry {
  readonly scrollTop: number
  readonly scrollHeight: number
  readonly clientHeight: number
}

export interface TimelinePageKeyEvent {
  readonly key: string
  readonly currentTarget: EventTarget | null
  preventDefault(): void
}

/** Share of the viewport height one page key moves; the remainder keeps the reader's place. */
const PAGE_SCROLL_RATIO = 0.9

/** Module state so the composer's PageUp/PageDown can reach the mounted timeline. */
let activeViewport: HTMLElement | null = null
let releaseFollow: (() => void) | undefined

export function attachTimelineViewport(element: HTMLElement | null, onNavigate?: () => void): void {
  activeViewport = element
  releaseFollow = onNavigate
}

export function pageDirectionForKey(key: string): TimelinePageDirection | null {
  if (key === 'PageUp') return 'up'
  if (key === 'PageDown') return 'down'
  return null
}

/** The 1px slack absorbs fractional scroll offsets. */
export function canScrollToward(geometry: ScrollGeometry, direction: TimelinePageDirection): boolean {
  if (geometry.scrollHeight <= geometry.clientHeight) return false
  if (direction === 'up') return geometry.scrollTop > 0
  return geometry.scrollTop + geometry.clientHeight < geometry.scrollHeight - 1
}

export function prefersReducedMotion(): boolean {
  return typeof window !== 'undefined' && window.matchMedia?.('(prefers-reduced-motion: reduce)').matches === true
}

/** Returns false when no timeline is mounted. */
export function scrollTimelinePage(direction: TimelinePageDirection): boolean {
  const viewport = activeViewport
  if (!viewport || !viewport.isConnected) return false
  releaseFollow?.()
  const distance = Math.round(viewport.clientHeight * PAGE_SCROLL_RATIO) * (direction === 'up' ? -1 : 1)
  viewport.scrollBy({ top: distance, behavior: prefersReducedMotion() ? 'auto' : 'smooth' })
  return true
}

/**
 * The textarea keeps the key while it can still scroll; then the timeline takes it. Returns true when the key was
 * consumed.
 */
export function handleTimelinePageKey(event: TimelinePageKeyEvent): boolean {
  const direction = pageDirectionForKey(event.key)
  if (direction === null) return false
  const target = event.currentTarget as Partial<ScrollGeometry> | null
  if (
    target &&
    typeof target.scrollTop === 'number' &&
    typeof target.scrollHeight === 'number' &&
    typeof target.clientHeight === 'number' &&
    canScrollToward(
      { scrollTop: target.scrollTop, scrollHeight: target.scrollHeight, clientHeight: target.clientHeight },
      direction,
    )
  ) {
    return false
  }
  if (!scrollTimelinePage(direction)) return false
  event.preventDefault()
  return true
}

export interface TimelineScrollKeys {
  /** Call from the composer's keydown handler; returns true when the timeline consumed the key. */
  readonly handlePageKey: (event: TimelinePageKeyEvent) => boolean
}

const timelineScrollKeys: TimelineScrollKeys = { handlePageKey: handleTimelinePageKey }

/** Stable handle; the timeline registers its viewport, so no provider is needed. */
export function useTimelineScrollKeys(): TimelineScrollKeys {
  return timelineScrollKeys
}
