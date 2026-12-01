import { type RefCallback, useCallback, useEffect, useState } from 'react'

const ANNOUNCEMENT_CLEAR_MS = 5000
const FOCUS_REQUEST_TIMEOUT_MS = 5000

/** A screen-reader announcement that clears itself after a while, so a repeat of the same message is announced again. */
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
 * Focus that an event asks for before its target is ready. The returned callback ref focuses its element
 * once the element is attached and `ready` is true, which can be a render or two after the request when
 * the target remounts; a request still unmet after a few seconds is dropped instead.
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

/** Reports whether a row's side chat is running to its parent, and reports it stopped when the row unmounts. */
export function useReportSideChatRunning(
  id: string,
  running: boolean,
  onRunningChange: (id: string, running: boolean) => void,
): void {
  useEffect(() => {
    onRunningChange(id, running)
    return () => onRunningChange(id, false)
  }, [id, running, onRunningChange])
}

/** A counter that advances whenever the window regains focus, so a reader can refetch what may have changed outside. */
export function useWindowFocusRevision(): number {
  const [revision, setRevision] = useState(0)
  useEffect(() => {
    const refresh = () => setRevision(current => current + 1)
    window.addEventListener('focus', refresh)
    return () => window.removeEventListener('focus', refresh)
  }, [])
  return revision
}
