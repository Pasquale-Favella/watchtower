import { useCallback, useEffect, useRef, useState } from 'react'

export type CopyResultNotice = 'idle' | 'copied' | 'failed'

/** A newer result restarts the countdown. */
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
