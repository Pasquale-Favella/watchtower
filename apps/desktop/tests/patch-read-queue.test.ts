import { describe, expect, it } from 'vitest'

import { createReadQueue, StaleReadError } from '../src/renderer/features/workspace/right-panel/patch-read-queue.js'

function deferred() {
  let resolve!: (value: string) => void
  const promise = new Promise<string>(done => {
    resolve = done
  })
  return { promise, resolve }
}

const flush = () => new Promise(resolve => setTimeout(resolve, 0))

describe('patch read queue', () => {
  it('keeps at most the limit in flight and serves the newest waiting read first', async () => {
    const enqueue = createReadQueue(2)
    const started: string[] = []
    const reads = new Map<string, ReturnType<typeof deferred>>()
    const read = (name: string) =>
      enqueue(
        () => {
          started.push(name)
          const pending = deferred()
          reads.set(name, pending)
          return pending.promise
        },
        () => true,
      )
    const results = ['a', 'b', 'c', 'd', 'e'].map(read)
    expect(started).toEqual(['a', 'b'])
    reads.get('a')?.resolve('a')
    await flush()
    expect(started).toEqual(['a', 'b', 'e'])
    reads.get('b')?.resolve('b')
    reads.get('e')?.resolve('e')
    await flush()
    expect(started).toEqual(['a', 'b', 'e', 'd', 'c'])
    reads.get('d')?.resolve('d')
    reads.get('c')?.resolve('c')
    await expect(Promise.all(results)).resolves.toEqual(['a', 'b', 'c', 'd', 'e'])
  })

  it('drops a waiting read whose view moved on and frees the slot after a failure', async () => {
    const enqueue = createReadQueue(1)
    let live = true
    const first = deferred()
    const started: string[] = []
    const running = enqueue(
      () => {
        started.push('first')
        return first.promise.then(() => Promise.reject(new Error('worker failed')))
      },
      () => true,
    )
    const stale = enqueue(
      () => {
        started.push('stale')
        return Promise.resolve('stale')
      },
      () => live,
    )
    live = false
    first.resolve('done')
    await expect(running).rejects.toThrow('worker failed')
    await expect(stale).rejects.toBeInstanceOf(StaleReadError)
    await expect(
      enqueue(
        () => Promise.resolve('next'),
        () => true,
      ),
    ).resolves.toBe('next')
    expect(started).toEqual(['first'])
  })
})
