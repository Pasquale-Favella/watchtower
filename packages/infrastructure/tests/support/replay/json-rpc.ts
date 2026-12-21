import { type Replay, startReplay } from '@watchtower/test-support/replay/engine'
import type { FrameRules } from '@watchtower/test-support/replay/match'
import type { Transcript } from '@watchtower/test-support/replay/transcript'
import type * as Cause from 'effect/Cause'
import * as Effect from 'effect/Effect'
import * as Predicate from 'effect/Predicate'
import * as Queue from 'effect/Queue'
import * as Schema from 'effect/Schema'
import type * as Scope from 'effect/Scope'
import * as Stream from 'effect/Stream'

import type { JsonRpcTransport } from '../../../src/agent-harnesses/drivers/json-rpc.js'

/** The channel of JSON-RPC frames. */
export const JSON_RPC_CHANNEL = 'jsonrpc'
/** An inbound line on this channel ends the agent's output, as if the process exited. Its frame is ignored. */
export const EOF_CHANNEL = 'eof'

export const isJsonRpcRequest = (frame: unknown): boolean =>
  Predicate.isObject(frame) && 'id' in frame && 'method' in frame
export const isJsonRpcResponse = (frame: unknown): boolean =>
  Predicate.isObject(frame) && 'id' in frame && !('method' in frame)

/**
 * Request ids the driver generates are captured from its outbound requests and rewritten in the agent's responses.
 * Ids of requests the agent sends (a permission request, say) are the agent's own and are compared as recorded.
 */
export const jsonRpcRules: FrameRules = {
  capture: [{ path: 'id', namespace: 'driver-request-id', when: isJsonRpcRequest }],
  rewriteInbound: [{ path: 'id', namespace: 'driver-request-id', when: isJsonRpcResponse }],
}

export interface JsonRpcReplay extends Replay {
  /** Hand this to the driver's transport seam (ACP `transportFactory`, Codex `codexAgentDriverFromTransport`). */
  readonly transport: JsonRpcTransport
  readonly closed: () => boolean
}

const decodeFrame = Schema.decodeUnknownEffect(Schema.fromJsonString(Schema.Unknown))

/**
 * A newline-delimited JSON-RPC peer that replays a transcript. Every outbound line the driver writes is parsed and
 * matched against the next `out` line; inbound lines are written to the driver's input as NDJSON.
 */
export const makeJsonRpcReplay = Effect.fnUntraced(function* (
  transcript: Transcript,
  options: { readonly rules?: FrameRules | undefined } = {},
): Effect.fn.Return<JsonRpcReplay, never, Scope.Scope> {
  const inbound = yield* Queue.unbounded<Uint8Array, Cause.Done>()
  const outbound = yield* Queue.unbounded<unknown>()
  const encoder = new TextEncoder()
  const decoder = new TextDecoder()
  let partial = ''
  let closed = false
  const transport: JsonRpcTransport = {
    input: Stream.fromQueue(inbound),
    write: bytes =>
      Effect.gen(function* () {
        const lines = (partial + decoder.decode(bytes, { stream: true })).split('\n')
        partial = lines.pop() ?? ''
        for (const line of lines) {
          if (line.trim().length === 0) continue
          yield* Queue.offer(outbound, yield* decodeFrame(line))
        }
      }),
    close: () =>
      Effect.suspend(() => {
        closed = true
        return Effect.asVoid(Queue.end(inbound))
      }),
  }
  const rules = options.rules ?? jsonRpcRules
  const replay = yield* startReplay(transcript, {
    defaultChannel: JSON_RPC_CHANNEL,
    rules: () => rules,
    peer: {
      deliver: (channel, frame) =>
        channel === EOF_CHANNEL
          ? Effect.asVoid(Queue.end(inbound))
          : Effect.asVoid(Queue.offer(inbound, encoder.encode(`${JSON.stringify(frame)}\n`))),
      next: () => Queue.take(outbound),
      leftovers: Effect.map(Queue.clear(outbound), frames =>
        frames.map(frame => ({ channel: JSON_RPC_CHANNEL, frame })),
      ),
    },
  })
  return { ...replay, transport, closed: () => closed }
})
