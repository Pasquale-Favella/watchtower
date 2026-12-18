import type { AgentDriverFailure } from '@watchtower/core/ports/agent-driver'
import type { AgentDriverEvent } from '@watchtower/shared/schemas/execution'
import type * as Cause from 'effect/Cause'
import * as Effect from 'effect/Effect'
import * as Queue from 'effect/Queue'
import * as Stream from 'effect/Stream'

/**
 * The bounded per-run event channel shared by the agent drivers: a bounded queue the driver offers translated events
 * to and the application drains once. Each driver keeps its own overflow policy (which error, whether the session is
 * poisoned); this module only answers whether an event fits.
 */
export type RunEventQueue = Queue.Queue<AgentDriverEvent, AgentDriverFailure | Cause.Done>

export interface RunChannelLimits {
  /** Queue capacity and the most events the channel holds. */
  readonly maxEvents: number
  /** Largest encoded size of one event. Unbounded when absent. */
  readonly maxEventBytes?: number | undefined
  /** Largest encoded size of every undrained event together. Not tracked when absent. */
  readonly maxBufferedBytes?: number | undefined
  /**
   * How the event count is measured. `queued` counts what the queue still holds; `consumed` counts an event until the
   * consumer has processed it, so a batch the stream took but has not emitted yet still counts.
   */
  readonly countEventsBy: 'queued' | 'consumed'
}

export interface RunChannel {
  readonly queue: RunEventQueue
  readonly limits: RunChannelLimits
  /** Offered events the consumer has not processed yet; tracked only when `countEventsBy` is `consumed`. */
  pendingEvents: number
  /** Encoded size of the undrained events; tracked only when `maxBufferedBytes` is set. */
  bufferedBytes: number
}

/** `closed` means the queue already ended, failed or shut down and the event was not offered. */
export type RunChannelOffer = 'offered' | 'count-exceeded' | 'bytes-exceeded' | 'closed'

/** The encoded size the drivers bound events by: UTF-8 bytes of the JSON form. */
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

/**
 * Offers one event without suspending. A byte limit is checked before the count, and nothing is recorded unless the
 * event was offered.
 */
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

/** The channel's events as a stream that releases each event's count and bytes once the consumer has processed it. */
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
