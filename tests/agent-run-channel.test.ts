import * as Effect from 'effect/Effect'
import * as Queue from 'effect/Queue'
import * as Stream from 'effect/Stream'

import {
  eventBytes,
  makeRunChannel,
  offerRunEvent,
  runChannelEvents,
} from '../src/infrastructure/agent-harnesses/drivers/run-channel.js'
import type { AgentDriverEvent } from '../src/shared/schemas/execution.js'
import { describe, expect, it } from './support/effect.js'

const text = (value: string): AgentDriverEvent => ({ kind: 'textDelta', text: value })

describe('agent run channel', () => {
  it.effect('refuses an event past the queued count without recording it', () =>
    Effect.gen(function* () {
      const channel = yield* makeRunChannel({ maxEvents: 2, countEventsBy: 'queued' })
      expect(yield* offerRunEvent(channel, text('a'))).toBe('offered')
      expect(yield* offerRunEvent(channel, text('b'))).toBe('offered')
      expect(yield* offerRunEvent(channel, text('c'))).toBe('count-exceeded')
      expect(yield* Queue.size(channel.queue)).toBe(2)
    }),
  )

  it.effect('checks a single event against its byte limit before the count', () =>
    Effect.gen(function* () {
      const event = text('x'.repeat(32))
      const channel = yield* makeRunChannel({
        maxEvents: 0,
        maxEventBytes: eventBytes(event) - 1,
        countEventsBy: 'queued',
      })
      expect(yield* offerRunEvent(channel, event)).toBe('bytes-exceeded')
    }),
  )

  it.effect('bounds the buffered bytes and releases them as the consumer drains', () =>
    Effect.gen(function* () {
      const event = text('payload')
      const bytes = eventBytes(event)
      const channel = yield* makeRunChannel({ maxEvents: 8, maxBufferedBytes: bytes * 2, countEventsBy: 'queued' })
      expect(yield* offerRunEvent(channel, event)).toBe('offered')
      expect(yield* offerRunEvent(channel, event)).toBe('offered')
      expect(channel.bufferedBytes).toBe(bytes * 2)
      expect(yield* offerRunEvent(channel, event)).toBe('bytes-exceeded')
      yield* Queue.end(channel.queue)
      const drained = yield* Stream.runCollect(runChannelEvents(channel))
      expect(drained).toHaveLength(2)
      expect(channel.bufferedBytes).toBe(0)
    }),
  )

  it.effect('counts consumed events until the stream has processed them', () =>
    Effect.gen(function* () {
      const channel = yield* makeRunChannel({ maxEvents: 2, countEventsBy: 'consumed' })
      yield* offerRunEvent(channel, text('a'))
      yield* offerRunEvent(channel, text('b'))
      expect(channel.pendingEvents).toBe(2)
      expect(yield* offerRunEvent(channel, text('c'))).toBe('count-exceeded')
      yield* Queue.end(channel.queue)
      yield* Stream.runDrain(runChannelEvents(channel))
      expect(channel.pendingEvents).toBe(0)
    }),
  )

  it.effect('reports a closed queue and records nothing', () =>
    Effect.gen(function* () {
      const channel = yield* makeRunChannel({ maxEvents: 4, maxBufferedBytes: 1024, countEventsBy: 'consumed' })
      yield* Queue.end(channel.queue)
      expect(yield* offerRunEvent(channel, text('late'))).toBe('closed')
      expect(channel.pendingEvents).toBe(0)
      expect(channel.bufferedBytes).toBe(0)
    }),
  )
})
