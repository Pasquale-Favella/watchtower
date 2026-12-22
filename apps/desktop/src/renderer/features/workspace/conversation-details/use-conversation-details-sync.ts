import { type RefCallback, useCallback, useEffect, useState } from 'react'

const ANNOUNCEMENT_CLEAR_MS = 5000
const FOCUS_REQUEST_TIMEOUT_MS = 5000

/** Clears itself after a while, so a repeat of the same message is announced again. */
export function useTransientAnnouncement(): readonly [string, (message: string) => void] {
  const [announcement, setAnnouncement] = useState('')
  useEffect(() => {
    if (announcement === '') return
    const clear = setTimeout(() => setAnnouncement(''), ANNOUNCEMENT_CLEAR_MS)
    return () => clearTimeout(clear)
  }, [announcement])
  return [announcement, setAnnouncement]
}

/**
 * For a target that remounts: focuses once the element is attached and `ready` is true, which can be a render or two
 * later. A request unmet after a few seconds is dropped.
 */
export function useDeferredFocus(ready: boolean): readonly [RefCallback<HTMLElement>, () => void] {
  const [requestedAt, setRequestedAt] = useState<number | null>(null)
  const target = useCallback(
    (element: HTMLElement | null) => {
      if (!element || !ready || requestedAt === null) return
      if (Date.now() - requestedAt <= FOCUS_REQUEST_TIMEOUT_MS) element.focus()
      setRequestedAt(null)
    },
    [ready, requestedAt],
  )
  const request = useCallback(() => setRequestedAt(Date.now()), [])
  return [target, request]
}
