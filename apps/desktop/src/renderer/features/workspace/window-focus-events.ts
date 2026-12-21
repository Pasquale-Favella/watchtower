import * as Effect from 'effect/Effect'
import * as Queue from 'effect/Queue'
import * as Stream from 'effect/Stream'

/**
 * The window's focus events, for as long as the stream runs; the listener is removed when it stops. A window
 * without a DOM emits nothing.
 */
export const windowFocusEvents: Stream.Stream<FocusEvent> = Stream.callback<FocusEvent>(queue =>
  typeof window === 'undefined'
    ? Effect.void
    : Effect.acquireRelease(
        Effect.sync(() => {
          const onFocus = (event: FocusEvent): void => {
            Queue.offerUnsafe(queue, event)
          }
          window.addEventListener('focus', onFocus)
          return onFocus
        }),
        onFocus => Effect.sync(() => window.removeEventListener('focus', onFocus)),
      ),
)
