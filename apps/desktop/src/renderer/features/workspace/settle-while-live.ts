/**
 * Lets an effect start async work whose superseded run (unmount, prop change, StrictMode remount) can never write
 * state. The effect must return a cleanup that flips `live`.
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
