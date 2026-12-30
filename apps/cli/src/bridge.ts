import { bridgeGreetingSchema } from '@watchtower/shared/schemas/machines'
import * as Deferred from 'effect/Deferred'
import * as Effect from 'effect/Effect'
import * as Exit from 'effect/Exit'
import * as Queue from 'effect/Queue'
import * as Schema from 'effect/Schema'
import * as Stdio from 'effect/Stdio'
import * as Stream from 'effect/Stream'

import { connectToServer } from './workspace-client.js'

const encodeGreeting = Schema.encodeEffect(Schema.fromJsonString(bridgeGreetingSchema))

/**
 * Carries one connection to this machine's server over stdin and stdout, for a Watchtower that started this command
 * over SSH. A frame is JSON without line breaks, so each is one line. Ends when either side closes.
 */
export const bridge = Effect.fn('Bridge.run')(function* (dataDir: string) {
  const stdio = yield* Stdio.Stdio
  const { port, appVersion } = yield* connectToServer(dataDir)
  const closed = yield* Deferred.make<undefined>()
  const lines = yield* Queue.unbounded<string>()
  yield* Queue.offer(lines, yield* encodeGreeting({ _tag: 'WatchtowerBridge', appVersion }))
  yield* Effect.acquireRelease(
    port.subscribe(
      frame => void Queue.offerUnsafe(lines, String(frame)),
      frame => Effect.asVoid(Queue.offer(lines, String(frame))),
    ),
    unsubscribe => Effect.sync(unsubscribe),
  )
  yield* Effect.acquireRelease(
    port.subscribeClose(() => Deferred.doneUnsafe(closed, Exit.succeed(undefined))),
    unsubscribe => Effect.sync(unsubscribe),
  )
  const outgoing = Stream.fromQueue(lines).pipe(
    Stream.map(line => `${line}\n`),
    Stream.run(stdio.stdout({ endOnDone: false })),
  )
  const incoming = stdio.stdin.pipe(
    Stream.decodeText(),
    Stream.splitLines,
    Stream.runForEach(line => port.send(line)),
  )
  yield* Effect.raceAllFirst([outgoing, incoming, Deferred.await(closed)]).pipe(
    // The other side went away, which is how a bridge ends.
    Effect.catchTags({ PlatformError: () => Effect.void, RpcPortError: () => Effect.void }),
  )
}, Effect.scoped)
