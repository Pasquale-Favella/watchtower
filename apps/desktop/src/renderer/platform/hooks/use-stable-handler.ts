import { useCallback, useLayoutEffect, useRef } from 'react'

/**
 * Keeps memoized children and third-party widgets from re-subscribing on new inline callbacks. Never call it during
 * render: it runs the handler committed last.
 */
export function useStableHandler<Args extends readonly unknown[], Result>(
  handler: (...args: Args) => Result,
): (...args: Args) => Result {
  const latest = useRef(handler)
  useLayoutEffect(() => {
    latest.current = handler
  })
  return useCallback((...args: Args) => latest.current(...args), [])
}
