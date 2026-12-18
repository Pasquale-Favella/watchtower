/** A queued read whose view moved on before its turn came; its caller has already stopped listening. */
export class StaleReadError extends Error {
  constructor() {
    super('The read was superseded before it started')
  }
}

/**
 * Runs at most `limit` reads at once, newest first. A fast scroll through the diff mounts many file headers, each
 * asking for its patch; sent at once they overflow the checkout worker's queue and fail. Serving the newest request
 * first loads the files now on screen before the ones scrolled past, and a read whose `live` check fails by its
 * turn is dropped without being sent.
 */
export function createReadQueue(limit: number) {
  const waiting: Array<() => void> = []
  let active = 0
  const pump = (): void => {
    while (active < limit) {
      const next = waiting.pop()
      if (!next) return
      next()
    }
  }
  return function enqueue<Value>(read: () => Promise<Value>, live: () => boolean): Promise<Value> {
    return new Promise<Value>((resolve, reject) => {
      waiting.push(() => {
        if (!live()) {
          reject(new StaleReadError())
          return
        }
        active++
        read()
          .then(resolve, reject)
          .finally(() => {
            active--
            pump()
          })
      })
      pump()
    })
  }
}
