import { useCallback, useLayoutEffect, useRef } from 'react'

/**
 * A function whose identity never changes and that calls the latest `handler`. It keeps memoized children and
 * third-party widgets (a code view, an IntersectionObserver ref) from re-rendering or re-subscribing whenever a parent
 * passes a new inline callback. Call it from events, observers and settled requests only, never during render: the
 * handler it calls is the one committed last, written before any passive Effect runs.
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
