import * as React from 'react'

const MOBILE_BREAKPOINT = 768

function subscribeToViewport(onChange: () => void): () => void {
  const mql = window.matchMedia(`(max-width: ${MOBILE_BREAKPOINT - 1}px)`)
  mql.addEventListener('change', onChange)
  return () => mql.removeEventListener('change', onChange)
}

function readIsMobile(): boolean {
  return window.innerWidth < MOBILE_BREAKPOINT
}

function readIsMobileOnServer(): boolean {
  return false
}

export function useIsMobile() {
  return React.useSyncExternalStore(subscribeToViewport, readIsMobile, readIsMobileOnServer)
}
