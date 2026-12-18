import { describe as describeEffect, it as itEffect } from '@watchtower/test-support/effect'
import { Cause, Deferred, Effect, Fiber, Queue, Stream } from 'effect'
import { describe, expect, it } from 'vitest'

import {
  closeChildProcess,
  JsonRpcClient,
  JsonRpcFailure,
  jsonRpcLimits,
  type JsonRpcTransport,
  killHarnessProcess,
  spawnJsonRpcStdio,
} from '../src/agent-harnesses/drivers/json-rpc.js'

const encoder = new TextEncoder()
const decoder = new TextDecoder()

function fakeTransport() {
  const incoming = Effect.runSync(Queue.unbounded<Uint8Array>())
  const outgoing = Effect.runSync(Queue.unbounded<Uint8Array>())
  let closed = false
  const transport: JsonRpcTransport = {
    input: Stream.fromQueue(incoming),
    write: bytes => Queue.offer(outgoing, bytes).pipe(Effect.asVoid),
    close: () =>
      Effect.sync(() => {
        closed = true
      }),
  }
  return {
    transport,
    incoming,
    outgoing,
    isClosed: () => closed,
    send: (message: unknown) => Queue.offer(incoming, encoder.encode(`${JSON.stringify(message)}\n`)),
    read: Effect.map(Queue.take(outgoing), bytes => JSON.parse(decoder.decode(bytes)) as Record<string, unknown>),
  }
}

describe('JSON-RPC client', () => {
  it('shares in-flight cleanup and its failure between concurrent callers', async () => {
    const started = Effect.runSync(Deferred.make<undefined>())
    const release = Effect.runSync(Deferred.make<undefined>())
    let closes = 0
    let secondFinished = false
    const results: string[] = []
    const transport: JsonRpcTransport = {
      input: Stream.never,
      write: () => Effect.void,
      close: () =>
        Effect.gen(function* () {
          closes++
          yield* Deferred.succeed(started, undefined)
          yield* Deferred.await(release)
          return yield* new JsonRpcFailure({ reason: 'cleanup-unconfirmed' })
        }),
    }
    await Effect.runPromiseExit(
      Effect.scoped(
        Effect.gen(function* () {
          const client = yield* JsonRpcClient.make(transport)
          const first = yield* Effect.forkScoped(Effect.result(client.close()))
          yield* Deferred.await(started)
          const second = yield* Effect.forkScoped(
            Effect.result(client.close()).pipe(
              Effect.tap(() =>
                Effect.sync(() => {
                  secondFinished = true
                }),
              ),
            ),
          )
          yield* Effect.yieldNow
          expect(secondFinished).toBe(false)
          yield* Deferred.succeed(release, undefined)
          results.push((yield* Fiber.join(first))._tag, (yield* Fiber.join(second))._tag)
        }),
      ),
    )
    expect(closes).toBe(1)
    expect(results).toEqual(['Failure', 'Failure'])
  })

  it('confirms cleanup of a real peer that the close signals to exit', async () => {
    // POSIX closes SIGTERM the peer's group, so it exits by signal rather than with a code.
    const { NodeServices } = await import('@effect/platform-node')
    const result = await Effect.runPromise(
      Effect.exit(
        Effect.scoped(
          Effect.gen(function* () {
            const peer = yield* spawnJsonRpcStdio(process.execPath, ['-e', 'setInterval(() => {}, 1000)'])
            yield* peer.close(5000)
          }),
        ).pipe(Effect.provide(NodeServices.layer)),
      ),
    )

    expect(result._tag).toBe('Success')
  })

  it('reports unconfirmed child-process cleanup when the peer does not exit by the deadline', async () => {
    let killCalls = 0
    const result = await Effect.runPromise(
      Effect.exit(
        closeChildProcess(
          () =>
            Effect.sync(() => {
              killCalls += 1
            }),
          () => Effect.never,
          5,
        ),
      ),
    )

    expect(killCalls).toBe(1)
    expect(result._tag).toBe('Failure')
    if (result._tag === 'Failure') {
      const failure = Cause.findError(result.cause)
      expect(failure._tag).toBe('Success')
      if (failure._tag === 'Success') expect(failure.success.reason).toBe('cleanup-unconfirmed')
    }
  })

  it('propagates a transport cleanup failure from explicit close', async () => {
    const transport: JsonRpcTransport = {
      input: Stream.empty,
      write: () => Effect.void,
      close: () => Effect.fail(new JsonRpcFailure({ reason: 'cleanup-unconfirmed' })),
    }
    const result = await Effect.runPromiseExit(
      Effect.scoped(
        Effect.gen(function* () {
          const client = yield* JsonRpcClient.make(transport)
          return yield* client.close()
        }),
      ),
    )

    expect(result._tag).toBe('Failure')
  })

  it('matches out-of-order responses to their original requests', async () => {
    const fake = fakeTransport()
    const result = await Effect.runPromise(
      Effect.scoped(
        Effect.gen(function* () {
          const client = yield* JsonRpcClient.make(fake.transport)
          const first = yield* Effect.forkScoped(client.request('first', { value: 1 }))
          const second = yield* Effect.forkScoped(client.request('second', { value: 2 }))
          const requestA = yield* fake.read
          const requestB = yield* fake.read
          const idA = requestA.id as number
          const idB = requestB.id as number
          yield* fake.send({ id: idB, result: { answer: 'second' } })
          yield* fake.send({ id: idA, result: { answer: 'first' } })
          return [yield* Fiber.join(first), yield* Fiber.join(second)]
        }),
      ),
    )

    expect(result).toEqual([{ answer: 'first' }, { answer: 'second' }])
  })

  it('holds native requests until the caller sends a decision response', async () => {
    const fake = fakeTransport()
    const result = await Effect.runPromise(
      Effect.scoped(
        Effect.gen(function* () {
          const client = yield* JsonRpcClient.make(fake.transport)
          const iterable = yield* Stream.toAsyncIterableEffect(client.incoming)
          const iterator = iterable[Symbol.asyncIterator]()
          yield* fake.send({ id: 'approval-7', method: 'execCommandApproval', params: { threadId: 'thread-1' } })
          const event = yield* Effect.tryPromise({
            try: () => iterator.next(),
            catch: () => new Error('stream failed'),
          })
          const beforeDecision = yield* Queue.size(fake.outgoing)
          yield* client.respond('approval-7', { decision: 'decline' })
          const response = yield* fake.read
          yield* Effect.tryPromise({ try: () => Promise.resolve(iterator.return?.()), catch: () => undefined }).pipe(
            Effect.ignore,
          )
          return { event: event.value, beforeDecision, response }
        }),
      ),
    )

    expect(result.event).toMatchObject({ _tag: 'Request', id: 'approval-7', method: 'execCommandApproval' })
    expect(result.beforeDecision).toBe(0)
    expect(result.response).toEqual({ id: 'approval-7', result: { decision: 'decline' } })
  })

  it('bounds incoming events consumed without acknowledgement', async () => {
    const fake = fakeTransport()
    const failure = await Effect.runPromise(
      Effect.scoped(
        Effect.gen(function* () {
          const client = yield* JsonRpcClient.make(fake.transport)
          const iterable = yield* Stream.toAsyncIterableEffect(client.incoming)
          const iterator = iterable[Symbol.asyncIterator]()
          for (let sequence = 0; sequence < jsonRpcLimits.maxIncomingMessages; sequence += 1) {
            yield* fake.send({ method: 'notice', params: { sequence } })
            yield* Effect.tryPromise({
              try: () => iterator.next(),
              catch: () => new Error('event stream failed early'),
            })
          }
          yield* fake.send({ method: 'one-too-many', params: {} })
          const result = yield* Effect.exit(
            Effect.tryPromise({ try: () => iterator.next(), catch: () => new Error('event stream failed') }),
          )
          return result._tag
        }),
      ),
    )

    expect(failure).toBe('Failure')
  })

  it('rejects malformed and oversized frames without exposing the payload', async () => {
    const fake = fakeTransport()
    const reason = await Effect.runPromise(
      Effect.scoped(
        Effect.gen(function* () {
          const client = yield* JsonRpcClient.make(fake.transport)
          const iterable = yield* Stream.toAsyncIterableEffect(client.incoming)
          const iterator = iterable[Symbol.asyncIterator]()
          yield* fake.send({ id: 3, result: 'x'.repeat(jsonRpcLimits.maxLineBytes + 1) })
          const result = yield* Effect.exit(
            Effect.tryPromise({ try: () => iterator.next(), catch: () => new Error('stream failed') }),
          )
          yield* Effect.tryPromise({ try: () => Promise.resolve(iterator.return?.()), catch: () => undefined }).pipe(
            Effect.ignore,
          )
          return result._tag
        }),
      ),
    )

    expect(reason).toBe('Failure')
  })

  it('fails outstanding requests on disconnect and closes the owned transport with its Scope', async () => {
    const fake = fakeTransport()
    const result = await Effect.runPromise(
      Effect.scoped(
        Effect.gen(function* () {
          const client = yield* JsonRpcClient.make(fake.transport)
          const pending = yield* Effect.forkScoped(client.request('never-resolves'))
          yield* fake.read
          yield* fake.send({ id: 999, result: 'unrelated' })
          yield* Queue.shutdown(fake.incoming)
          const exit = yield* Fiber.await(pending)
          return exit._tag
        }),
      ),
    )

    expect(result).toBe('Failure')
    expect(fake.isClosed()).toBe(true)
  })
})

describeEffect('killHarnessProcess', () => {
  itEffect.effect(
    'finishes a Windows tree kill bounded by the close deadline when the closing caller is interrupted',
    () =>
      Effect.gen(function* () {
        const events: string[] = []
        const killStarted = yield* Deferred.make<undefined>()
        const releaseKill = yield* Deferred.make<undefined>()
        const handle = { pid: 4321, kill: () => Effect.sync(() => events.push('handle.kill')) }
        const closing = yield* Effect.forkChild(
          closeChildProcess(
            () =>
              killHarnessProcess(handle, 5000, {
                platform: 'win32',
                killTree: (pid, timeoutMs) =>
                  Deferred.succeed(killStarted, undefined).pipe(
                    Effect.andThen(Deferred.await(releaseKill)),
                    Effect.andThen(Effect.sync(() => events.push(`tree ${pid} within ${timeoutMs}`))),
                  ),
              }),
            () => Effect.never,
            5000,
          ),
        )
        yield* Deferred.await(killStarted)
        // The caller gives up mid-kill (an inspection a Refresh replaces): the interruption waits for the tree kill.
        const interrupting = yield* Effect.forkChild(Fiber.interrupt(closing))
        yield* Effect.yieldNow
        expect(events).toEqual([])
        yield* Deferred.succeed(releaseKill, undefined)
        yield* Fiber.join(interrupting)
        expect(events).toEqual(['tree 4321 within 5000'])
      }),
  )
})
