import { useEffect, useState } from 'react'

/** The value once it has stopped changing for `delayMs`. */
export function useSettled<A>(value: A, delayMs: number): A {
  const [settled, setSettled] = useState(value)
  useEffect(() => {
    const timer = window.setTimeout(() => setSettled(value), delayMs)
    return () => window.clearTimeout(timer)
  }, [value, delayMs])
  return settled
}
