import { useEffect, useRef } from 'react'

/**
 * Open, the panel root takes DOM focus, so Escape folds a panel the user opened (a click, the summon shortcut: the
 * window is focused). A peek is shown without focus, so the OS sends it no keys until it is clicked; it folds on its
 * own (the main process's timer) or on a click elsewhere. Focusing an element never activates the window, so a peek
 * still steals nothing.
 *
 * Once a fresh frame is on screen (two animation frames), the page tells the main process (`panelPainted`), which
 * reveals the window it showed transparent.
 */
export function useOrbPanelReveal(expanded: boolean, panelPainted: () => void): React.RefObject<HTMLDivElement | null> {
  const rootRef = useRef<HTMLDivElement>(null)
  useEffect(() => {
    if (!expanded) return
    rootRef.current?.focus({ preventScroll: true })
    let frame = requestAnimationFrame(() => {
      frame = requestAnimationFrame(panelPainted)
    })
    return () => cancelAnimationFrame(frame)
  }, [expanded, panelPainted])
  return rootRef
}
