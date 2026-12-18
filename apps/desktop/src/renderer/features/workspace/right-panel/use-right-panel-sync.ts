import { useEffect, useEffectEvent, useSyncExternalStore } from 'react'

import { isMac } from '../platform-labels.js'
import { isTerminalFocusTarget } from '../terminal/terminal-keys.js'
import { RIGHT_PANEL_WIDE_BREAKPOINT } from './right-panel-state.js'

const WIDE_QUERY = `(min-width: ${RIGHT_PANEL_WIDE_BREAKPOINT}px)`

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
