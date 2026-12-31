import { useEffect, useRef } from 'react'

/**
 * The open root takes DOM focus so Tab starts from the top. Focusing an element never activates the window, so a peek steals
 * nothing.
 * Main shows the window transparent and reveals it on `panelPainted`, sent two animation frames later, once a fresh
 * frame is on screen.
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
