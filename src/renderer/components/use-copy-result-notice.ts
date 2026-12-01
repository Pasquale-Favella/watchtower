import { useCallback, useEffect, useRef, useState } from 'react'

export type CopyResultNotice = 'idle' | 'copied' | 'failed'

/**
 * A passing notice for the outcome of a copy: `show` sets it, and it returns to `idle` after `ms`, whether the
 * copy worked or not. A newer result restarts the countdown, and the timer is cleared on unmount.
 */
export function useCopyResultNotice(ms: number): {
  readonly state: CopyResultNotice
  readonly show: (result: 'copied' | 'failed') => void
} {
  const [state, setState] = useState<CopyResultNotice>('idle')
  const timer = useRef<number | undefined>(undefined)
  useEffect(() => () => window.clearTimeout(timer.current), [])
  const show = useCallback(
    (result: 'copied' | 'failed') => {
      setState(result)
      window.clearTimeout(timer.current)
      timer.current = window.setTimeout(() => setState('idle'), ms)
    },
    [ms],
  )
  return { state, show }
}
