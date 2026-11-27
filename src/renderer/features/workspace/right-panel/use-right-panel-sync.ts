import { useCallback, useEffect, useEffectEvent, useRef, useState, useSyncExternalStore } from 'react'

import { isMac } from '../platform-labels.js'
import { isTerminalFocusTarget } from '../terminal/terminal-keys.js'
import { RIGHT_PANEL_WIDE_BREAKPOINT } from './right-panel-state.js'

const REFRESH_DEBOUNCE_MS = 250
const WIDE_QUERY = `(min-width: ${RIGHT_PANEL_WIDE_BREAKPOINT}px)`

export interface PanelRevealRequest {
  readonly ownerKey: string
  readonly path: string
  readonly line: number
  readonly mode: string
}

/** Delivers window requests to reveal a review comment that belongs to this panel's owner. */
export function usePanelReviewCommentReveal(
  ownerKey: string | undefined,
  onReveal: (request: PanelRevealRequest) => void,
): void {
  const reveal = useEffectEvent(onReveal)
  useEffect(() => {
    function revealComment(event: Event): void {
      const detail = (event as CustomEvent<PanelRevealRequest>).detail
      if (detail.ownerKey !== ownerKey) return
      reveal(detail)
    }
    window.addEventListener('watchtower:reveal-review-comment', revealComment)
    return () => window.removeEventListener('watchtower:reveal-review-comment', revealComment)
  }, [ownerKey])
}

/** While `enabled`, the platform close-tab shortcut (Cmd+W / Ctrl+W) outside terminals and menus calls `onClose`. */
export function usePanelCloseShortcut(enabled: boolean, onClose: () => void): void {
  const close = useEffectEvent(onClose)
  useEffect(() => {
    if (!enabled) return
    const onKeyDown = (event: KeyboardEvent) => {
      const mod = isMac ? event.metaKey && !event.ctrlKey : event.ctrlKey && !event.metaKey
      if (
        event.defaultPrevented ||
        event.repeat ||
        !mod ||
        event.altKey ||
        event.shiftKey ||
        event.code !== 'KeyW' ||
        isTerminalFocusTarget(event.target)
      )
        return
      if (
        document.querySelector(
          '[data-slot="dropdown-menu-content"]:not([data-closed]),[data-slot="alert-dialog-content"],[data-slot="dialog-content"]',
        )
      )
        return
      event.preventDefault()
      close()
    }
    window.addEventListener('keydown', onKeyDown)
    return () => window.removeEventListener('keydown', onKeyDown)
  }, [enabled])
}

/**
 * Bumps the revision once per refreshKey change and once per window focus, each debounced. Callers reload
 * their data when the revision changes, and the refresh button bumps it immediately.
 */
export function useInspectionRevision(open: boolean, refreshKey: number) {
  const [revision, setRevision] = useState(0)
  const bump = useCallback(() => setRevision(value => value + 1), [])
  const lastRefreshKey = useRef(refreshKey)

  useEffect(() => {
    if (lastRefreshKey.current === refreshKey) return
    lastRefreshKey.current = refreshKey
    const timer = window.setTimeout(bump, REFRESH_DEBOUNCE_MS)
    return () => window.clearTimeout(timer)
  }, [refreshKey, bump])

  useEffect(() => {
    if (!open) return
    let timer: number | undefined
    const onFocus = () => {
      window.clearTimeout(timer)
      timer = window.setTimeout(bump, REFRESH_DEBOUNCE_MS)
    }
    window.addEventListener('focus', onFocus)
    window.addEventListener('watchtower:checkout-files-changed', onFocus)
    return () => {
      window.removeEventListener('focus', onFocus)
      window.removeEventListener('watchtower:checkout-files-changed', onFocus)
      window.clearTimeout(timer)
    }
  }, [open, bump])

  return { revision, refresh: bump }
}

function canMatchMedia(): boolean {
  return typeof window !== 'undefined' && typeof window.matchMedia === 'function'
}

function subscribeWideViewport(onChange: () => void): () => void {
  if (!canMatchMedia()) return () => undefined
  const media = window.matchMedia(WIDE_QUERY)
  media.addEventListener('change', onChange)
  return () => media.removeEventListener('change', onChange)
}

/** Server render and tests without matchMedia default to the wide layout, as before. */
function readWideViewportOnServer(): boolean {
  return true
}

function readWideViewport(): boolean {
  return canMatchMedia() ? window.matchMedia(WIDE_QUERY).matches : true
}

/** Inline placement needs the wide layout; narrower windows use the sheet. */
export function useWideViewport(): boolean {
  return useSyncExternalStore(subscribeWideViewport, readWideViewport, readWideViewportOnServer)
}
