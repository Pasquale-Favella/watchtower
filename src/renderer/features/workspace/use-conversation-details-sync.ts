import { useEffect, useState } from 'react'

const ANNOUNCEMENT_CLEAR_MS = 5000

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
