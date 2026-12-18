import { useSyncExternalStore } from 'react'

function mediaQueryList(query: string): MediaQueryList | undefined {
  return typeof window === 'undefined' ? undefined : window.matchMedia?.(query)
}

/** Whether a CSS media query matches, kept current as the OS or viewport changes. */
export function useMediaQuery(query: string): boolean {
  return useSyncExternalStore(
    onChange => {
      const media = mediaQueryList(query)
      media?.addEventListener('change', onChange)
      return () => media?.removeEventListener('change', onChange)
    },
    () => mediaQueryList(query)?.matches ?? false,
    () => false,
  )
}

export const PREFERS_DARK_QUERY = '(prefers-color-scheme: dark)'
export const PREFERS_REDUCED_MOTION_QUERY = '(prefers-reduced-motion: reduce)'
