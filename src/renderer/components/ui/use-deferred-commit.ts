import { useCallback, useEffect, useLayoutEffect, useRef } from 'react'

/**
 * Holds the latest value of a stream of changes and reports it once, after the changes have rested for `delayMs`.
 * `flush` reports it now; `cancel` drops it. Unmounting flushes, so a pending change is finished, not lost.
 * `schedule`, `flush` and `cancel` are stable and meant for event handlers.
 */
export function useDeferredCommit<Value>(
  onCommit: (value: Value) => void,
  delayMs: number,
): {
  readonly schedule: (value: Value) => void
  readonly flush: () => void
  readonly cancel: () => void
} {
  // Handlers and the timer call the latest callback; it is written before any passive Effect or unmount cleanup runs.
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
