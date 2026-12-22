import * as Effect from 'effect/Effect'
import * as Queue from 'effect/Queue'
import * as Stream from 'effect/Stream'

/** Emits nothing in a window without a DOM. */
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
