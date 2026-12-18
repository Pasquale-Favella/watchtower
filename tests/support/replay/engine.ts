import * as Effect from 'effect/Effect'
import * as Fiber from 'effect/Fiber'
import * as Schema from 'effect/Schema'
import type * as Scope from 'effect/Scope'

import { type FrameRules, matchOutbound, ReplayBindings, rewriteInbound } from './match.js'
import type { Transcript } from './transcript.js'

const preview = (frame: unknown): string => {
  const json = JSON.stringify(frame) ?? 'undefined'
  return json.length > 4000 ? `${json.slice(0, 4000)}…` : json
}

/** The live traffic diverged from the transcript, or the driver sent a frame the transcript does not have. */
export class ReplayMismatch extends Schema.TaggedError<ReplayMismatch>()('ReplayMismatch', {
  transcript: Schema.String,
  line: Schema.Number,
  channel: Schema.String,
  message: Schema.String,
  path: Schema.optional(Schema.String),
  expected: Schema.optional(Schema.Unknown),
  actual: Schema.optional(Schema.Unknown),
}) {}

/** The fake side of one transport: it delivers inbound frames to the driver and hands over what the driver sent. */
export interface ReplayPeer {
  /** Delivers an inbound frame on a channel. */
  readonly deliver: (channel: string, frame: unknown) => Effect.Effect<void>
  /** Waits for the next frame the driver sends on a channel. */
  readonly next: (channel: string) => Effect.Effect<unknown>
  /** Outbound frames the driver sent that no transcript line consumed. */
  readonly leftovers: Effect.Effect<ReadonlyArray<{ readonly channel: string; readonly frame: unknown }>>
}

export interface Replay {
  readonly transcript: Transcript
  readonly bindings: ReplayBindings
  /** Runs a scenario, failing it as soon as the transcript diverges instead of waiting for a frame that never comes. */
  readonly guard: <A, E, R>(effect: Effect.Effect<A, E, R>) => Effect.Effect<A, E | ReplayMismatch, R>
  /** Waits until every line was replayed or matched, then fails if the driver sent frames the transcript lacks. */
  readonly awaitComplete: Effect.Effect<void, ReplayMismatch>
}

export interface ReplayOptions {
  readonly peer: ReplayPeer
  readonly defaultChannel: string
  readonly rules: (channel: string) => FrameRules
  readonly bindings?: ReplayBindings | undefined
}

/**
 * Plays a transcript against a peer in a fiber of the caller's Scope. Lines run in order: an `in` line is delivered at
 * once, an `out` line waits for the driver's next frame on its channel and compares it with the recording. Frames on
 * other channels queue meanwhile, so only the order within a channel is asserted.
 */
export const startReplay = Effect.fnUntraced(function* (
  transcript: Transcript,
  options: ReplayOptions,
): Effect.fn.Return<Replay, never, Scope.Scope> {
  const bindings = options.bindings ?? new ReplayBindings()
  const run = Effect.gen(function* () {
    for (const line of transcript.lines) {
      const channel = line.channel ?? options.defaultChannel
      const rules = options.rules(channel)
      if (line.dir === 'in') {
        yield* options.peer.deliver(channel, rewriteInbound(line.frame, rules, bindings))
        continue
      }
      const live = yield* options.peer.next(channel)
      const difference = matchOutbound(line.frame, live, rules, bindings)
      if (difference) {
        return yield* new ReplayMismatch({
          transcript: transcript.name,
          line: line.source,
          channel,
          message: `${transcript.name}:${line.source} ${channel} frame differs at ${difference.path} (${difference.reason}). Live frame: ${preview(live)}`,
          path: difference.path,
          expected: difference.expected,
          actual: live,
        })
      }
    }
  })
  const runner = yield* Effect.forkScoped(run)
  return {
    transcript,
    bindings,
    guard: effect => Effect.raceFirst(effect, Fiber.join(runner).pipe(Effect.andThen(Effect.never))),
    awaitComplete: Effect.gen(function* () {
      yield* Fiber.join(runner)
      const [extra] = yield* options.peer.leftovers
      if (extra) {
        return yield* new ReplayMismatch({
          transcript: transcript.name,
          line: (transcript.lines.at(-1)?.source ?? 0) + 1,
          channel: extra.channel,
          message: `${transcript.name}: the driver sent a ${extra.channel} frame after the transcript ended.`,
          actual: extra.frame,
        })
      }
    }),
  } satisfies Replay
})
