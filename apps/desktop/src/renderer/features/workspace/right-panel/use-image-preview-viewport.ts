import { type RefObject, useEffect, useState } from 'react'

/** The client size of `root`, kept current with a ResizeObserver; zero until the first measurement. */
export function useImagePreviewViewport(root: RefObject<HTMLElement | null>): {
  readonly width: number
  readonly height: number
} {
  const [viewport, setViewport] = useState({ width: 0, height: 0 })
  useEffect(() => {
    if (!root.current) return
    const node = root.current
    const resize = new ResizeObserver(() => setViewport({ width: node.clientWidth, height: node.clientHeight }))
    resize.observe(node)
    return () => resize.disconnect()
  }, [root])
  return viewport
}
