import type { AgentDriverFailure } from '@watchtower/core/ports/agent-driver'
import type { AgentDriverEvent } from '@watchtower/shared/schemas/execution'
import type * as Cause from 'effect/Cause'
import * as Effect from 'effect/Effect'
import * as Queue from 'effect/Queue'
import * as Stream from 'effect/Stream'

/**
 * Overflow policy (which error, whether the session is poisoned) belongs to each driver; this module only answers
 * whether an event fits.
 */
export type RunEventQueue = Queue.Queue<AgentDriverEvent, AgentDriverFailure | Cause.Done>

export interface RunChannelLimits {
  readonly maxEvents: number
  /** Unbounded when absent. */
  readonly maxEventBytes?: number | undefined
  /** Encoded size of all undrained events together. Not tracked when absent. */
  readonly maxBufferedBytes?: number | undefined
  /**
   * `queued` counts what the queue still holds; `consumed` counts an event until the consumer has processed it, so
   * a batch the stream took but has not emitted still counts.
   */
  readonly countEventsBy: 'queued' | 'consumed'
}

export interface RunChannel {
  readonly queue: RunEventQueue
  readonly limits: RunChannelLimits
  /** Tracked only when `countEventsBy` is `consumed`. */
  pendingEvents: number
  /** Tracked only when `maxBufferedBytes` is set. */
  bufferedBytes: number
}

/** `closed`: the queue already ended, failed or shut down. */
export type RunChannelOffer = 'offered' | 'count-exceeded' | 'bytes-exceeded' | 'closed'

export const eventBytes = (event: unknown): number => new TextEncoder().encode(JSON.stringify(event)).byteLength

export const makeRunChannel = (limits: RunChannelLimits): Effect.Effect<RunChannel> =>
  Effect.map(
    Queue.bounded<AgentDriverEvent, AgentDriverFailure | Cause.Done>(limits.maxEvents),
    (queue): RunChannel => ({
      queue,
      limits,
      pendingEvents: 0,
      bufferedBytes: 0,
    }),
  )

/** Nothing is recorded unless the event was offered. */
export const offerRunEvent = (channel: RunChannel, event: AgentDriverEvent): Effect.Effect<RunChannelOffer> =>
  Effect.sync(() => {
    const { limits } = channel
    const measured = limits.maxEventBytes !== undefined || limits.maxBufferedBytes !== undefined
    const bytes = measured ? eventBytes(event) : 0
    if (
      (limits.maxEventBytes !== undefined && bytes > limits.maxEventBytes) ||
      (limits.maxBufferedBytes !== undefined && channel.bufferedBytes + bytes > limits.maxBufferedBytes)
    )
      return 'bytes-exceeded'
    const count = limits.countEventsBy === 'consumed' ? channel.pendingEvents : Queue.sizeUnsafe(channel.queue)
    if (count >= limits.maxEvents) return 'count-exceeded'
    if (!Queue.offerUnsafe(channel.queue, event)) return 'closed'
    if (limits.countEventsBy === 'consumed') channel.pendingEvents += 1
    if (limits.maxBufferedBytes !== undefined) channel.bufferedBytes += bytes
    return 'offered'
  })

export const runChannelEvents = (channel: RunChannel): Stream.Stream<AgentDriverEvent, AgentDriverFailure> => {
  const events = Stream.fromQueue(channel.queue)
  const { limits } = channel
  if (limits.countEventsBy !== 'consumed' && limits.maxBufferedBytes === undefined) return events
  return events.pipe(
    Stream.tap(event =>
      Effect.sync(() => {
        if (limits.countEventsBy === 'consumed') channel.pendingEvents = Math.max(0, channel.pendingEvents - 1)
        if (limits.maxBufferedBytes !== undefined)
          channel.bufferedBytes = Math.max(0, channel.bufferedBytes - eventBytes(event))
      }),
    ),
  )
}
