import { useCallback, useState } from 'react'

/** Whether an element is in view, or about to be. */
export function useNearViewport() {
  const [isNear, setNear] = useState(false)
  const ref = useCallback((element: Element | null) => {
    if (!element) return
    const observer = new IntersectionObserver(entries => setNear(entries.at(-1)?.isIntersecting ?? false), {
      // The view is a list that scrolls, which a margin on the window would not reach past.
      scrollMargin: '400px',
    })
    observer.observe(element)
    return () => observer.disconnect()
  }, [])
  return { ref, isNear }
}
