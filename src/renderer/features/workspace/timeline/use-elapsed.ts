import { useState, useSyncExternalStore } from 'react'

const TICK_MS = 1000

interface Clock {
  readonly subscribe: (onChange: () => void) => () => void
  readonly getSnapshot: () => number
}

/** A per-hook clock: it re-reads the time when a subscriber attaches and then ticks every second. */
function createClock(): Clock {
  let now = Date.now()
  return {
    subscribe: onChange => {
      now = Date.now()
      const id = window.setInterval(() => {
        now = Date.now()
        onChange()
      }, TICK_MS)
      return () => {
        window.clearInterval(id)
      }
    },
    getSnapshot: () => now,
  }
}

function subscribeNever(): () => void {
  return () => undefined
}

/** Milliseconds since a durable timestamp, refreshed every second while active; null when inactive or unknown. */
export function useElapsedMs(since: string | null, active: boolean): number | null {
  const [clock] = useState(createClock)
  const now = useSyncExternalStore(active ? clock.subscribe : subscribeNever, clock.getSnapshot, clock.getSnapshot)
  const started = since ? Date.parse(since) : Number.NaN
  if (!active || !Number.isFinite(started)) return null
  return Math.max(0, now - started)
}
