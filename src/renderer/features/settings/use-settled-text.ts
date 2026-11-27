import { useEffect, useState } from 'react'

/** The query as the search sees it: it follows the typed text once typing has paused for `delayMs`. */
export function useSettledText(text: string, delayMs: number): string {
  const [settled, setSettled] = useState(text)
  useEffect(() => {
    const timer = window.setTimeout(() => setSettled(text), delayMs)
    return () => window.clearTimeout(timer)
  }, [text, delayMs])
  return settled
}
