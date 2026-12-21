import type {
  CanUseTool,
  Options,
  PermissionResult,
  Query,
  SDKMessage,
  SDKUserMessage,
} from '@anthropic-ai/claude-agent-sdk'
import { type Replay, startReplay } from '@watchtower/test-support/replay/engine'
import { type FrameRules, ReplayBindings } from '@watchtower/test-support/replay/match'
import type { Transcript } from '@watchtower/test-support/replay/transcript'
import * as Deferred from 'effect/Deferred'
import * as Effect from 'effect/Effect'
import * as Predicate from 'effect/Predicate'
import * as Queue from 'effect/Queue'
import type * as Scope from 'effect/Scope'

import type { ClaudeAgentSdk } from '../../../src/agent-harnesses/drivers/claude/driver.js'

/**
 * Channels of a Claude Agent SDK transcript.
 *
 * - `message`: `in` frames are `SDKMessage`s the query yields; `out` frames are `SDKUserMessage`s the driver streams
 *   into the prompt iterable.
 * - `canUseTool`: an `in` frame `{ toolName, input, options }` invokes the driver's `canUseTool` callback (`options`
 *   without `signal`); the next `out` frame is the `PermissionResult` it resolves to.
 * - `control`: `out` frames are the control calls the driver makes on the query, `{ subtype: 'interrupt' }` and
 *   `{ subtype: 'set_permission_mode', mode }`, named as on the SDK control protocol.
 * - `end`: an `in` line ends the query's message stream, as when the Claude process exits.
 */
export const CLAUDE_CHANNELS = {
  message: 'message',
  canUseTool: 'canUseTool',
  control: 'control',
  end: 'end',
} as const

/**
 * Message uuids the driver generates are captured and rewritten where the SDK echoes them. The native session id is
 * bound when the query starts, from the recorded `system/init` to the id the driver chose.
 */
export const claudeRules: FrameRules = {
  capture: [{ path: 'uuid', namespace: 'user-message-uuid' }],
  rewriteInbound: [
    { path: 'session_id', namespace: 'session-id' },
    { path: 'user_message_uuid', namespace: 'user-message-uuid' },
    { path: 'user_message_uuids.*', namespace: 'user-message-uuid' },
  ],
}

interface QueryCall {
  readonly prompt: string | AsyncIterable<SDKUserMessage>
  readonly options: Options
}

interface CanUseToolFrame {
  readonly toolName: string
  readonly input: Record<string, unknown>
  readonly options: Omit<Parameters<CanUseTool>[2], 'signal'>
}

const END = Symbol('end')

/** A callback the CLI would make while reading its output; it runs when the pump reaches it, as in the SDK. */
interface FeedCall {
  readonly call: () => void
}

type FeedItem = SDKMessage | typeof END | FeedCall

const isFeedCall = (item: FeedItem): item is FeedCall => item !== END && 'call' in item

/**
 * The message stream a query yields; pulled by the driver's pump, fed by the replay. A callback item runs only once
 * the pump has processed every message before it, which keeps the order the Claude process wrote.
 */
class MessageFeed {
  readonly #buffer: Array<FeedItem> = []
  #waiting: ((message: FeedItem) => void) | undefined

  push(message: FeedItem): void {
    const waiting = this.#waiting
    this.#waiting = undefined
    if (waiting) waiting(message)
    else this.#buffer.push(message)
  }

  pull(): Promise<FeedItem> {
    const next = this.#buffer.shift()
    if (next !== undefined) return Promise.resolve(next)
    return new Promise(resolve => {
      this.#waiting = resolve
    })
  }
}

export interface ClaudeReplay extends Replay {
  /** Pass as `makeClaudeAgentDriver({ sdk })`. A transcript covers one query. */
  readonly sdk: ClaudeAgentSdk
  readonly queryOptions: Effect.Effect<Options>
  readonly closed: () => boolean
}

const recordedSessionId = (transcript: Transcript): string | undefined => {
  for (const line of transcript.lines) {
    const frame = line.frame
    if (
      line.dir === 'in' &&
      Predicate.isObject(frame) &&
      'type' in frame &&
      frame.type === 'system' &&
      'session_id' in frame &&
      typeof frame.session_id === 'string'
    )
      return frame.session_id
  }
  return undefined
}

/** A fake `ClaudeAgentSdk` whose single query replays a transcript and asserts what the driver sends back. */
export const makeClaudeReplay = Effect.fnUntraced(function* (
  transcript: Transcript,
  options: { readonly rules?: FrameRules | undefined } = {},
): Effect.fn.Return<ClaudeReplay, never, Scope.Scope> {
  const bindings = new ReplayBindings()
  const started = yield* Deferred.make<QueryCall>()
  const control = yield* Queue.unbounded<unknown>()
  const feed = new MessageFeed()
  const abort = new AbortController()
  const permissionResults = yield* Queue.unbounded<Promise<PermissionResult | null>>()
  let promptIterator: AsyncIterator<SDKUserMessage> | undefined
  let closed = false
  const recordedSession = recordedSessionId(transcript)

  const sdk: ClaudeAgentSdk = {
    query: ({ prompt, options: queryOptions = {} }) => {
      if (Deferred.isDoneUnsafe(started)) throw new Error('The replay transcript covers a single SDK query.')
      const liveSession = queryOptions.sessionId ?? queryOptions.resume
      if (recordedSession !== undefined && liveSession !== undefined)
        bindings.bind('session-id', recordedSession, liveSession)
      Deferred.doneUnsafe(started, Effect.succeed({ prompt, options: queryOptions }))
      const controlCall = (frame: unknown) => {
        Queue.offerUnsafe(control, frame)
        return Promise.resolve()
      }
      async function* messages(): AsyncGenerator<SDKMessage, void> {
        while (true) {
          const next = await feed.pull()
          if (next === END) return
          if (isFeedCall(next)) next.call()
          else yield next
        }
      }
      return Object.assign(messages(), {
        interrupt: () => controlCall({ subtype: 'interrupt' }),
        setPermissionMode: (mode: string) => controlCall({ subtype: 'set_permission_mode', mode }),
        close: () => {
          closed = true
          abort.abort()
          feed.push(END)
        },
      }) as unknown as Query
    },
  }

  const prompt = Effect.gen(function* () {
    const call = yield* Deferred.await(started)
    if (typeof call.prompt === 'string') return yield* Effect.die(new Error('The driver must stream SDK input.'))
    const iterable = call.prompt
    promptIterator ??= iterable[Symbol.asyncIterator]()
    return promptIterator
  })

  const rules = options.rules ?? claudeRules
  const replay = yield* startReplay(transcript, {
    bindings,
    defaultChannel: CLAUDE_CHANNELS.message,
    rules: channel => (channel === CLAUDE_CHANNELS.message ? rules : {}),
    peer: {
      deliver: (channel, frame) =>
        Effect.gen(function* () {
          if (channel === CLAUDE_CHANNELS.end) return feed.push(END)
          if (channel === CLAUDE_CHANNELS.canUseTool) {
            const call = yield* Deferred.await(started)
            const request = frame as CanUseToolFrame
            const canUseTool = call.options.canUseTool
            if (!canUseTool) return yield* Effect.die(new Error('The driver did not install canUseTool.'))
            feed.push({
              call: () => {
                Queue.offerUnsafe(
                  permissionResults,
                  canUseTool(request.toolName, request.input, { ...request.options, signal: abort.signal }),
                )
              },
            })
            return
          }
          yield* Deferred.await(started)
          feed.push(frame as SDKMessage)
        }),
      next: channel => {
        if (channel === CLAUDE_CHANNELS.control) return Queue.take(control)
        if (channel === CLAUDE_CHANNELS.canUseTool)
          return Effect.flatMap(Queue.take(permissionResults), result => Effect.promise(() => result))
        return Effect.flatMap(prompt, iterator =>
          Effect.promise(() => iterator.next()).pipe(Effect.map(next => (next.done ? undefined : next.value))),
        )
      },
      leftovers: Effect.gen(function* () {
        const frames = yield* Queue.clear(control)
        const unanswered = yield* Queue.clear(permissionResults)
        return [
          ...frames.map(frame => ({ channel: CLAUDE_CHANNELS.control, frame })),
          ...unanswered.map(() => ({ channel: CLAUDE_CHANNELS.canUseTool, frame: 'unconsumed canUseTool result' })),
        ]
      }),
    },
  })
  return {
    ...replay,
    sdk,
    queryOptions: Effect.map(Deferred.await(started), call => call.options),
    closed: () => closed,
  }
})
