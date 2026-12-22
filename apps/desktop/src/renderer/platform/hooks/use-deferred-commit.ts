import { useCallback, useEffect, useLayoutEffect, useRef } from 'react'

/**
 * Reports once, after the changes have rested for `delayMs`. Unmounting flushes, so a pending change is not lost. The
 * returned functions are stable and meant for event handlers.
 */
export function useDeferredCommit<Value>(
  onCommit: (value: Value) => void,
  delayMs: number,
): {
  readonly schedule: (value: Value) => void
  readonly flush: () => void
  readonly cancel: () => void
} {
  // Written before any passive Effect or unmount cleanup runs, so they call the latest callback.
  const latest = useRef(onCommit)
  useLayoutEffect(() => {
    latest.current = onCommit
  })
  const unsent = useRef<{ readonly value: Value } | null>(null)
  const timer = useRef<number | undefined>(undefined)
  const cancel = useCallback(() => {
    window.clearTimeout(timer.current)
    unsent.current = null
  }, [])
  const flush = useCallback(() => {
    window.clearTimeout(timer.current)
    const pending = unsent.current
    unsent.current = null
    if (pending !== null) latest.current(pending.value)
  }, [])
  const schedule = useCallback(
    (value: Value) => {
      unsent.current = { value }
      window.clearTimeout(timer.current)
      timer.current = window.setTimeout(flush, delayMs)
    },
    [flush, delayMs],
  )
  useEffect(() => flush, [flush])
  return { schedule, flush, cancel }
}
