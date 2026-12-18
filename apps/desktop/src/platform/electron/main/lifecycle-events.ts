import * as Context from 'effect/Context'
import * as Effect from 'effect/Effect'
import * as Layer from 'effect/Layer'
import * as PubSub from 'effect/PubSub'
import * as Stream from 'effect/Stream'

import { LifecycleHub, type LifecyclePublishEvent } from '@/platform/electron/main/rpc/lifecycle.js'

/** A lifecycle event, or the data worker's replacement (which makes every window snapshot again). */
export type LifecycleTopicEvent = LifecyclePublishEvent | { readonly _tag: 'WorkerReplaced' }

/** Events published before the hub subscribes (harness detection, settings and the updater report during boot) are
 *  replayed to it, up to this many. */
const EARLY_EVENT_REPLAY = 256

/**
 * The main isolate's lifecycle topic. Stores and adapters publish into it as a dependency; the lifecycle hub is its
 * subscriber and projects each event to the windows. Publishing never waits: the topic is unbounded.
 */
export class LifecycleEvents extends Context.Service<
  LifecycleEvents,
  {
    readonly publish: (event: LifecycleTopicEvent) => Effect.Effect<void>
    /** For sources outside Effect (the worker port, the Electron updater). */
    readonly publishUnsafe: (event: LifecycleTopicEvent) => void
    readonly events: Stream.Stream<LifecycleTopicEvent>
  }
>()('watchtower/main/LifecycleEvents') {
  static readonly layer: Layer.Layer<LifecycleEvents> = Layer.effect(
    LifecycleEvents,
    Effect.gen(function* () {
      const pubsub = yield* Effect.acquireRelease(
        PubSub.unbounded<LifecycleTopicEvent>({ replay: EARLY_EVENT_REPLAY }),
        PubSub.shutdown,
      )
      return LifecycleEvents.of({
        publish: event => PubSub.publish(pubsub, event).pipe(Effect.asVoid),
        publishUnsafe: event => {
          PubSub.publishUnsafe(pubsub, event)
        },
        events: Stream.fromPubSub(pubsub),
      })
    }),
  )
}

/** Feeds the topic into the lifecycle hub, in publication order, for the lifetime of the layer. */
export const LifecycleRelayLive: Layer.Layer<never, never, LifecycleEvents | LifecycleHub> = Layer.effectDiscard(
  Effect.gen(function* () {
    const topic = yield* LifecycleEvents
    const hub = yield* LifecycleHub
    yield* topic.events.pipe(
      Stream.runForEach(event => (event._tag === 'WorkerReplaced' ? hub.workerReplaced : hub.publish(event))),
      Effect.forkScoped({ startImmediately: true }),
    )
  }),
)
