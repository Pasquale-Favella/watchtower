import { type RefObject, useEffect, useState } from 'react'

/** Height of the element that contains the referenced node, kept in sync by a ResizeObserver. */
export function useTerminalContainerHeight(ref: RefObject<HTMLElement | null>): number {
  const [height, setHeight] = useState(0)
  useEffect(() => {
    const container = ref.current?.parentElement
    if (!container) return
    const observer = new ResizeObserver(entries => {
      const entry = entries[0]
      if (entry) setHeight(entry.contentRect.height)
    })
    observer.observe(container)
    return () => observer.disconnect()
  }, [ref])
  return height
}
