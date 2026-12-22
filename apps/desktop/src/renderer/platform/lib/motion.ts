import { useGSAP } from '@gsap/react'
import gsap from 'gsap'
import type { RefObject } from 'react'

/** Animations stay off under vitest so tests see the settled DOM. */
function underTest(): boolean {
  return typeof process !== 'undefined' && Boolean(process.env?.VITEST)
}

/** The in-app switch or the OS setting. Safe when matchMedia is absent. */
export function reducedMotion(): boolean {
  if (typeof document !== 'undefined' && document.documentElement.hasAttribute('data-reduce-motion')) return true
  if (typeof window === 'undefined' || typeof window.matchMedia !== 'function') return false
  try {
    return window.matchMedia('(prefers-reduced-motion: reduce)').matches
  } catch {
    return false
  }
}

export function motionEnabled(): boolean {
  if (underTest()) return false
  if (typeof window === 'undefined' || typeof window.matchMedia !== 'function') return false
  return !reducedMotion()
}

export function motionClass(base: string, animated: string): string {
  return motionEnabled() ? `${base} ${animated}` : base
}

/**
 * The stagger is capped so the sweep stays under 400ms for any bar count. Re-runs when `deps` change, not on data
 * re-renders.
 */
export function useBarGrowIn(scope: RefObject<HTMLElement | null>, selector: string, deps: unknown[]): void {
  useGSAP(
    () => {
      if (!motionEnabled()) return
      const bars = gsap.utils.toArray<HTMLElement>(selector, scope.current)
      if (!bars.length) return
      const each = Math.min(0.02, 0.26 / Math.max(1, bars.length - 1))
      gsap.from(bars, {
        scaleY: 0,
        transformOrigin: 'bottom',
        duration: 0.14,
        ease: 'power1.out',
        stagger: each,
      })
    },
    { scope, dependencies: deps },
  )
}

/**
 * Transform and opacity only, so it never fights the MessageScroller's positioning. Runs once per mounted row, so a
 * streaming bubble keeps its entrance.
 */
export function useChatRowIn(scope: RefObject<HTMLElement | null>): void {
  useGSAP(
    () => {
      if (!motionEnabled()) return
      if (!scope.current) return
      gsap.from(scope.current, {
        opacity: 0,
        y: 6,
        duration: 0.2,
        ease: 'power1.out',
      })
    },
    { scope },
  )
}
