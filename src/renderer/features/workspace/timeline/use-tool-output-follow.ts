import { type UIEvent, useCallback, useLayoutEffect, useRef } from 'react'

/** Keeps a running output scrolled to its end while the reader has not scrolled away from it. */
export function useToolOutputFollow(running: boolean, content: string, wrapped: boolean) {
  const viewport = useRef<HTMLPreElement | null>(null)
  const following = useRef(true)
  useLayoutEffect(() => {
    if (running && following.current && viewport.current) {
      viewport.current.scrollTop = viewport.current.scrollHeight
    }
  }, [content, running, wrapped])
  const onScroll = useCallback((event: UIEvent<HTMLPreElement>) => {
    const element = event.currentTarget
    following.current = element.scrollHeight - element.scrollTop - element.clientHeight <= 8
  }, [])
  return { viewport, onScroll }
}
