import { useRef, useState } from 'react'

/**
 * `run` returns null while a task runs. The guard is synchronous, so a second Enter in the same frame cannot start a
 * twin.
 */
export function useExclusiveTask() {
  const [pending, setPending] = useState(false)
  const running = useRef(false)

  function run<A>(work: () => Promise<A>): Promise<A> | null {
    if (running.current) return null
    running.current = true
    setPending(true)
    return work().finally(() => {
      running.current = false
      setPending(false)
    })
  }

  /** For handlers that run before the next render; `pending` lags until then. */
  function isRunning(): boolean {
    return running.current
  }

  return { pending, run, isRunning }
}
