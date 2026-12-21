import { describe, expect, it } from '@watchtower/test-support/effect'
import { matchOutbound, ReplayBindings, rewriteInbound } from '@watchtower/test-support/replay/match'
import { parseTranscript } from '@watchtower/test-support/replay/transcript'
import * as Effect from 'effect/Effect'
import * as Exit from 'effect/Exit'
import * as Queue from 'effect/Queue'
import * as Stream from 'effect/Stream'

import { makeJsonRpcReplay } from './json-rpc.js'

const encoder = new TextEncoder()
const decoder = new TextDecoder()
const ndjson = (...lines: unknown[]) => lines.map(line => JSON.stringify(line)).join('\n')
const frame = (value: unknown) => encoder.encode(`${JSON.stringify(value)}\n`)

describe('replay frame matching', () => {
  it('binds captured values, rewrites inbound references and ignores volatile paths', () => {
    const bindings = new ReplayBindings()
    const rules = {
      capture: [{ path: 'id', namespace: 'request' }],
      rewriteInbound: [{ path: 'id', namespace: 'request' }],
      ignore: [{ path: 'params.at' }],
    }
    expect(
      matchOutbound(
        { id: 4, method: 'ping', params: { at: 1 } },
        { id: 9, method: 'ping', params: { at: 2 } },
        rules,
        bindings,
      ),
    ).toBeUndefined()
    expect(rewriteInbound({ id: 4, result: {} }, rules, bindings)).toEqual({ id: 9, result: {} })
    expect(matchOutbound({ id: 4, method: 'ping' }, { id: 10, method: 'ping' }, rules, bindings)?.reason).toContain(
      'already bound',
    )
  })

  it('reports the first differing path', () => {
    const difference = matchOutbound(
      { params: { items: ['a', 'b'] } },
      { params: { items: ['a', 'c'] } },
      {},
      new ReplayBindings(),
    )
    expect(difference).toMatchObject({ path: 'params.items.1', expected: 'b', actual: 'c' })
  })

  it.effect('rejects a malformed transcript line with its line number', () =>
    Effect.gen(function* () {
      const exit = yield* Effect.exit(
        parseTranscript('broken', `${ndjson({ dir: 'in', frame: {} })}\n\n{"dir":"sideways"}`),
      )
      expect(exit).toEqual(Exit.fail(expect.objectContaining({ _tag: 'TranscriptError', line: 3 })))
    }),
  )
})

describe('JSON-RPC replay peer', () => {
  it.effect('replays inbound frames once the outbound frame before them matched', () =>
    Effect.gen(function* () {
      const transcript = yield* parseTranscript(
        'echo',
        ndjson(
          { dir: 'out', frame: { jsonrpc: '2.0', id: 0, method: 'echo', params: { text: 'hi' } } },
          { dir: 'in', delayMs: 12, frame: { jsonrpc: '2.0', id: 0, result: { text: 'hi' } } },
        ),
      )
      const replay = yield* makeJsonRpcReplay(transcript)
      const responses = yield* Queue.unbounded<unknown>()
      yield* Effect.forkScoped(
        Stream.runForEach(replay.transport.input, bytes => Queue.offer(responses, JSON.parse(decoder.decode(bytes)))),
      )
      yield* replay.transport.write(frame({ jsonrpc: '2.0', id: 7, method: 'echo', params: { text: 'hi' } }))
      expect(yield* Queue.take(responses)).toEqual({ jsonrpc: '2.0', id: 7, result: { text: 'hi' } })
      yield* replay.awaitComplete
    }),
  )

  it.effect('fails with the transcript line when an outbound frame differs', () =>
    Effect.gen(function* () {
      const transcript = yield* parseTranscript(
        'differs',
        ndjson({ dir: 'out', frame: { jsonrpc: '2.0', id: 0, method: 'echo', params: { text: 'hi' } } }),
      )
      const replay = yield* makeJsonRpcReplay(transcript)
      yield* replay.transport.write(frame({ jsonrpc: '2.0', id: 0, method: 'echo', params: { text: 'bye' } }))
      const exit = yield* Effect.exit(replay.guard(Effect.never))
      expect(exit).toEqual(
        Exit.fail(expect.objectContaining({ _tag: 'ReplayMismatch', line: 1, path: 'params.text', expected: 'hi' })),
      )
    }),
  )

  it.effect('fails when the driver sends a frame the transcript does not have', () =>
    Effect.gen(function* () {
      const replay = yield* makeJsonRpcReplay(yield* parseTranscript('empty', ''))
      yield* replay.transport.write(frame({ jsonrpc: '2.0', method: 'session/cancel', params: {} }))
      const exit = yield* Effect.exit(replay.awaitComplete)
      expect(exit).toEqual(Exit.fail(expect.objectContaining({ _tag: 'ReplayMismatch', channel: 'jsonrpc' })))
    }),
  )
})
