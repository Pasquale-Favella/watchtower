import { useRef, useState } from 'react'

/**
 * One async task at a time for a component: `run` starts `work` unless one is already running (then it returns
 * null), and `pending` shows it. The guard is synchronous, so a second Enter in the same frame cannot start a twin.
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

  /** Whether a task is running now, for handlers that run before the next render. */
  function isRunning(): boolean {
    return running.current
  }

  return { pending, run, isRunning }
}
