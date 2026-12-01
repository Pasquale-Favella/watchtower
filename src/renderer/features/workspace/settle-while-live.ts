/**
 * Hands a promise's outcome to `onValue` or `onError` only while `live()` still holds.
 * Effects start async work through it and flip `live` in their cleanup (a local flag, an
 * AbortSignal or a generation counter), so a superseded run (unmount, prop change, StrictMode
 * remount) can never write state. The effect must return that cleanup.
 */
export function settleWhileLive<Value>(
  promise: Promise<Value>,
  live: () => boolean,
  onValue: (value: Value) => void,
  onError: (cause: unknown) => void,
): void {
  promise.then(
    value => {
      if (live()) onValue(value)
    },
    cause => {
      if (live()) onError(cause)
    },
  )
}
