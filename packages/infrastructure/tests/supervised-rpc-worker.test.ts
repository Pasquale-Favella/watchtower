import { describe, expect, it, observeSleeps } from '@watchtower/test-support/effect'
import * as Deferred from 'effect/Deferred'
import * as Duration from 'effect/Duration'
import * as Effect from 'effect/Effect'
import * as Exit from 'effect/Exit'
import * as Fiber from 'effect/Fiber'
import * as Option from 'effect/Option'
import * as Ref from 'effect/Ref'
import * as Scope from 'effect/Scope'
import * as Stream from 'effect/Stream'
import * as SubscriptionRef from 'effect/SubscriptionRef'
import * as TestClock from 'effect/testing/TestClock'

import {
  SupervisedRpcWorker,
  type SupervisedRpcWorkerRefusal,
  type SupervisedRpcWorkerState,
} from '../src/runtime/supervised-rpc-worker.js'

/** An Exit's failure reasons without their annotations: `make` is an Effect.fn, so its causes carry a stack frame. */
function reasonsOf(exit: Exit.Exit<unknown, unknown>): ReadonlyArray<readonly [string, unknown?]> {
  if (Exit.isSuccess(exit)) return []
  return exit.cause.reasons.map(reason =>
    reason._tag === 'Fail' ? ['Fail', reason.error] : reason._tag === 'Die' ? ['Die', reason.defect] : [reason._tag],
  )
}

class Refused {
  constructor(readonly reason: SupervisedRpcWorkerRefusal) {}
}

interface FakeGeneration {
  readonly number: number
  readonly fail: Deferred.Deferred<undefined>
  readonly emit: (event: string) => Effect.Effect<void>
}

/** A fake worker: each generation's client answers with its number; tests kill it through `fail`. */
const makeFake = Effect.gen(function* () {
  const generations: Array<FakeGeneration> = []
  const log: Array<string> = []
  const bootFailures = yield* Ref.make(0)
  const spawn = (emit: (event: string) => Effect.Effect<void>) =>
    Effect.gen(function* () {
      if ((yield* Ref.getAndUpdate(bootFailures, n => Math.max(0, n - 1))) > 0) return yield* Effect.fail('boot failed')
      const number = generations.length + 1
      const fail = yield* Deferred.make<undefined>()
      generations.push({ number, fail, emit })
      yield* Effect.addFinalizer(() => Effect.sync(() => log.push(`scope-closed:${number}`)))
      return {
        client: { number },
        failed: Deferred.await(fail),
        close: (remaining: Duration.Duration) =>
          Effect.sync(() => log.push(`close:${number}:${Duration.toMillis(remaining)}`)),
      }
    })
  const generation = (index: number): FakeGeneration => {
    const found = generations[index]
    if (!found) throw new Error(`generation ${index + 1} was not spawned`)
    return found
  }
  return { generations, generation, log, bootFailures, spawn }
})

const awaitState = (
  status: SubscriptionRef.SubscriptionRef<{ readonly state: SupervisedRpcWorkerState; readonly generation: number }>,
  state: SupervisedRpcWorkerState,
  generation?: number,
) =>
  SubscriptionRef.changes(status).pipe(
    Stream.filter(value => value.state === state && (generation === undefined || value.generation === generation)),
    Stream.runHead,
  )

const refused = (reason: SupervisedRpcWorkerRefusal) => new Refused(reason)

describe('SupervisedRpcWorker', () => {
  it.effect('refuses calls beyond capacity as overloaded and releases admission when calls settle', () =>
    Effect.gen(function* () {
      const fake = yield* makeFake
      const worker = yield* SupervisedRpcWorker.make({
        spawn: fake.spawn,
        capacity: 2,
        overflow: 'fail',
        drainTimeout: '1 second',
        refused,
      })
      const gate = yield* Deferred.make<undefined>()
      const held = yield* Effect.forEach([1, 2], () =>
        Effect.forkChild(
          worker.use(() => Deferred.await(gate)),
          { startImmediately: true },
        ),
      )
      const overflow = yield* Effect.flip(worker.use(client => Effect.succeed(client.number)))
      expect(overflow).toEqual(new Refused('overloaded'))
      yield* Deferred.succeed(gate, undefined)
      yield* Fiber.joinAll(held)
      expect(yield* worker.use(client => Effect.succeed(client.number))).toBe(1)
    }),
  )

  it.effect('queues calls beyond capacity when overflow waits', () =>
    Effect.gen(function* () {
      const fake = yield* makeFake
      const worker = yield* SupervisedRpcWorker.make({
        spawn: fake.spawn,
        capacity: 1,
        drainTimeout: '1 second',
        refused,
      })
      const gate = yield* Deferred.make<undefined>()
      const first = yield* Effect.forkChild(
        worker.use(() => Deferred.await(gate)),
        { startImmediately: true },
      )
      const queued = yield* Effect.forkChild(
        worker.use(client => Effect.succeed(client.number)),
        {
          startImmediately: true,
        },
      )
      yield* Effect.yieldNow
      expect(queued.pollUnsafe()).toBeUndefined()
      yield* Deferred.succeed(gate, undefined)
      yield* Fiber.join(first)
      expect(yield* Fiber.join(queued)).toBe(1)
    }),
  )

  it.effect('never respawns a generation that failed to boot', () =>
    Effect.gen(function* () {
      const fake = yield* makeFake
      yield* Ref.set(fake.bootFailures, 1)
      const exit = yield* Effect.exit(
        SupervisedRpcWorker.make({ spawn: fake.spawn, capacity: 1, respawn: true, drainTimeout: '1 second', refused }),
      )
      expect(reasonsOf(exit)).toEqual([['Fail', 'boot failed']])
      expect(fake.generations).toHaveLength(0)
    }),
  )

  it.effect('fails in-flight calls on a crash without replay and respawns after the backoff on the Clock', () =>
    observeSleeps(sleeps =>
      Effect.gen(function* () {
        const fake = yield* makeFake
        const replaced = yield* Deferred.make<undefined>()
        const worker = yield* SupervisedRpcWorker.make({
          spawn: fake.spawn,
          capacity: 4,
          respawn: true,
          respawnDelay: () => Effect.succeed(Duration.seconds(1)),
          drainTimeout: '1 second',
          refused,
          onReplaced: Deferred.succeed(replaced, undefined),
        })
        const sent = yield* Ref.make(0)
        const inFlight = yield* Effect.forkChild(
          worker.use(() =>
            Effect.andThen(
              Ref.update(sent, n => n + 1),
              Effect.never,
            ),
          ),
          { startImmediately: true },
        )
        yield* Deferred.succeed(fake.generation(0).fail, undefined)
        expect(yield* Effect.flip(Fiber.join(inFlight))).toEqual(new Refused('unavailable'))

        yield* sleeps.awaitSleep('1 second')
        // A call during the backoff is refused rather than parked behind the replacement.
        expect(yield* Effect.flip(worker.use(client => Effect.succeed(client.number)))).toEqual(
          new Refused('unavailable'),
        )
        expect(fake.log).toContain('scope-closed:1')
        expect(fake.generations).toHaveLength(1)
        yield* TestClock.adjust('1 second')
        yield* Deferred.await(replaced)
        expect(yield* worker.use(client => Effect.succeed(client.number))).toBe(2)
        expect(yield* Ref.get(sent)).toBe(1)
        expect(Option.map(yield* awaitState(worker.status, 'ready', 2), value => value.generation)).toEqual(
          Option.some(2),
        )
      }),
    ),
  )

  it.effect('becomes unavailable when a replacement fails to boot', () =>
    observeSleeps(sleeps =>
      Effect.gen(function* () {
        const fake = yield* makeFake
        const worker = yield* SupervisedRpcWorker.make({
          spawn: fake.spawn,
          capacity: 1,
          respawn: true,
          respawnDelay: () => Effect.succeed(Duration.seconds(1)),
          drainTimeout: '1 second',
          refused,
        })
        yield* Ref.set(fake.bootFailures, 1)
        yield* Deferred.succeed(fake.generation(0).fail, undefined)
        yield* sleeps.awaitSleep('1 second')
        yield* TestClock.adjust('1 second')
        yield* awaitState(worker.status, 'unavailable')
        expect(yield* Effect.flip(worker.use(client => Effect.succeed(client.number)))).toEqual(
          new Refused('unavailable'),
        )
        expect(fake.generations).toHaveLength(1)
      }),
    ),
  )

  it.effect('drains admitted calls before the graceful shutdown and closes the generation', () =>
    Effect.gen(function* () {
      const fake = yield* makeFake
      const scope = yield* Scope.make()
      const worker = yield* SupervisedRpcWorker.make({
        spawn: fake.spawn,
        capacity: 2,
        drainTimeout: '2 seconds',
        refused,
        shutdown: client => Effect.sync(() => fake.log.push(`shutdown:${client.number}`)),
      }).pipe(Scope.provide(scope))
      const gate = yield* Deferred.make<undefined>()
      const call = yield* Effect.forkChild(
        worker.use(() =>
          Effect.andThen(
            Deferred.await(gate),
            Effect.sync(() => fake.log.push('call-done')),
          ),
        ),
        { startImmediately: true },
      )
      const closing = yield* Effect.forkChild(Scope.close(scope, Exit.void), { startImmediately: true })
      yield* Effect.yieldNow
      expect(fake.log).toEqual([])
      expect(yield* Effect.flip(worker.use(client => Effect.succeed(client.number)))).toEqual(
        new Refused('unavailable'),
      )
      yield* Deferred.succeed(gate, undefined)
      yield* Fiber.join(call)
      yield* Fiber.join(closing)
      expect(fake.log).toEqual(['call-done', 'shutdown:1', 'close:1:2000', 'scope-closed:1'])
      expect((yield* SubscriptionRef.get(worker.status)).state).toBe('stopped')
    }),
  )

  it.effect('asks a respawned generation to close before its scope closes', () =>
    Effect.gen(function* () {
      const fake = yield* makeFake
      const scope = yield* Scope.make()
      const worker = yield* SupervisedRpcWorker.make({
        spawn: fake.spawn,
        capacity: 1,
        respawn: true,
        respawnDelay: () => Effect.succeed(Duration.zero),
        drainTimeout: '1 second',
        shutdown: client => Effect.sync(() => fake.log.push(`shutdown:${client.number}`)),
        refused,
      }).pipe(Scope.provide(scope))
      const respawned = yield* Effect.forkChild(awaitState(worker.status, 'ready', 2), { startImmediately: true })
      yield* Deferred.succeed(fake.generation(0).fail, undefined)
      yield* TestClock.adjust(1)
      yield* Fiber.join(respawned)
      yield* Scope.close(scope, Exit.void)
      expect(fake.log).toEqual(['scope-closed:1', 'shutdown:2', 'close:2:1000', 'scope-closed:2'])
    }),
  )

  it.effect('fails calls still running when the drain deadline expires, then releases the generation', () =>
    Effect.gen(function* () {
      const fake = yield* makeFake
      const scope = yield* Scope.make()
      const worker = yield* SupervisedRpcWorker.make({
        spawn: fake.spawn,
        capacity: 1,
        drainTimeout: '1 second',
        refused,
        shutdown: () => Effect.sync(() => fake.log.push('shutdown')),
      }).pipe(Scope.provide(scope))
      const stuck = yield* Effect.forkChild(
        worker.use(() => Effect.never),
        { startImmediately: true },
      )
      const closing = yield* Effect.forkChild(Scope.close(scope, Exit.void), { startImmediately: true })
      yield* TestClock.adjust('1 second')
      yield* Fiber.join(closing)
      expect(yield* Effect.flip(Fiber.join(stuck))).toEqual(new Refused('unavailable'))
      // No time is left for a graceful request; native cleanup still runs.
      expect(fake.log).toEqual(['close:1:0', 'scope-closed:1'])
    }),
  )

  it.effect('reports a defect from native cleanup through the scope close', () =>
    Effect.gen(function* () {
      const scope = yield* Scope.make()
      yield* SupervisedRpcWorker.make({
        spawn: () =>
          Effect.succeed({ client: {}, failed: Effect.never, close: () => Effect.die('cleanup unconfirmed') }),
        capacity: 1,
        drainTimeout: '1 second',
        refused,
      }).pipe(Scope.provide(scope))
      const exit = yield* Effect.exit(Scope.close(scope, Exit.void))
      expect(reasonsOf(exit)).toEqual([['Die', 'cleanup unconfirmed']])
    }),
  )

  it.effect('streams events in order and drops events from a retired generation', () =>
    observeSleeps(sleeps =>
      Effect.gen(function* () {
        const fake = yield* makeFake
        const worker = yield* SupervisedRpcWorker.make({
          spawn: fake.spawn,
          capacity: 1,
          respawn: true,
          respawnDelay: () => Effect.succeed(Duration.seconds(1)),
          drainTimeout: '1 second',
          refused,
        })
        const subscribed = yield* Deferred.make<undefined>()
        const collected = yield* Effect.forkChild(
          Stream.unwrap(Effect.as(Deferred.succeed(subscribed, undefined), worker.events)).pipe(
            Stream.take(3),
            Stream.runCollect,
          ),
          { startImmediately: true },
        )
        yield* Deferred.await(subscribed)
        yield* Effect.yieldNow
        const first = fake.generation(0)
        yield* first.emit('a')
        yield* first.emit('b')
        yield* Deferred.succeed(first.fail, undefined)
        yield* sleeps.awaitSleep('1 second')
        yield* TestClock.adjust('1 second')
        yield* awaitState(worker.status, 'ready', 2)
        yield* first.emit('stale')
        yield* fake.generation(1).emit('c')
        expect(Array.from(yield* Fiber.join(collected))).toEqual(['a', 'b', 'c'])
      }),
    ),
  )
})

describe('SupervisedRpcWorker.replace', () => {
  it.effect('parks calls during a forced replacement and serves them on the replacement', () =>
    Effect.gen(function* () {
      const fake = yield* makeFake
      const replaced = yield* Ref.make(0)
      const worker = yield* SupervisedRpcWorker.make({
        spawn: fake.spawn,
        capacity: 4,
        respawn: true,
        drainTimeout: '1 second',
        refused,
        onReplaced: Ref.update(replaced, n => n + 1),
      })
      const target = yield* worker.use(client => Effect.succeed(client))
      const inFlight = yield* Effect.forkChild(
        worker.use(() => Effect.never),
        { startImmediately: true },
      )
      const retiring = yield* Deferred.make<undefined>()
      const retired = yield* Deferred.make<undefined>()
      const replacement = yield* Effect.forkChild(
        worker.replace({
          target,
          retire: () => Effect.andThen(Deferred.succeed(retiring, undefined), Deferred.await(retired)),
          deadline: '1 second',
          timedOut: () => 'late',
        }),
        { startImmediately: true },
      )
      yield* Deferred.await(retiring)
      expect(SubscriptionRef.getUnsafe(worker.status).state).toBe('replacing')
      const parked = yield* Effect.forkChild(
        worker.use(client => Effect.succeed(client.number)),
        { startImmediately: true },
      )
      yield* Effect.yieldNow
      expect(parked.pollUnsafe()).toBeUndefined()
      expect(inFlight.pollUnsafe()).toBeUndefined()

      yield* Deferred.succeed(retired, undefined)
      yield* Fiber.join(replacement)
      // The retired generation's in-flight call fails; nothing is replayed.
      expect(yield* Effect.flip(Fiber.join(inFlight))).toEqual(new Refused('unavailable'))
      expect(yield* Fiber.join(parked)).toBe(2)
      expect(fake.log).toContain('scope-closed:1')
      expect(yield* Ref.get(replaced)).toBe(1)
      expect(SubscriptionRef.getUnsafe(worker.status)).toEqual({ state: 'ready', generation: 2 })
      // The monitor follows the replacement: its crash starts a respawn.
      yield* Deferred.succeed(fake.generation(1).fail, undefined)
      expect(Option.isSome(yield* awaitState(worker.status, 'respawning'))).toBe(true)
    }),
  )

  it.effect('fails closed when retirement fails: no replacement, the target scope stays open', () =>
    Effect.gen(function* () {
      const fake = yield* makeFake
      const worker = yield* SupervisedRpcWorker.make({
        spawn: fake.spawn,
        capacity: 2,
        respawn: true,
        drainTimeout: '1 second',
        refused,
      })
      const target = yield* worker.use(client => Effect.succeed(client))
      const outcome = yield* Effect.flip(
        worker.replace({
          target,
          retire: () => Effect.fail('termination failed'),
          deadline: '1 second',
          timedOut: () => 'late',
        }),
      )
      expect(outcome).toBe('termination failed')
      expect(fake.generations).toHaveLength(1)
      expect(fake.log).not.toContain('scope-closed:1')
      expect(SubscriptionRef.getUnsafe(worker.status).state).toBe('unavailable')
      expect(yield* Effect.flip(worker.use(client => Effect.succeed(client.number)))).toEqual(
        new Refused('unavailable'),
      )
      // A replacement of a generation that is no longer live does nothing.
      yield* worker.replace({ target, retire: () => Effect.void, deadline: '1 second', timedOut: () => 'late' })
      expect(fake.generations).toHaveLength(1)
    }),
  )

  it.effect('bounds the replacement by its deadline on the caller Clock and closes the late generation', () =>
    Effect.gen(function* () {
      const fake = yield* makeFake
      const log: Array<string> = []
      const spawn: typeof fake.spawn = emit =>
        fake.generations.length === 0
          ? fake.spawn(emit)
          : Effect.andThen(
              Effect.addFinalizer(() => Effect.sync(() => log.push('late-closed'))),
              Effect.never,
            )
      const worker = yield* SupervisedRpcWorker.make({
        spawn,
        capacity: 2,
        respawn: true,
        drainTimeout: '1 second',
        refused,
      })
      const target = yield* worker.use(client => Effect.succeed(client))
      const replacement = yield* Effect.forkChild(
        worker.replace({ target, retire: () => Effect.void, deadline: '20 millis', timedOut: () => 'late' }),
        { startImmediately: true },
      )
      const parked = yield* Effect.forkChild(
        worker.use(client => Effect.succeed(client.number)),
        { startImmediately: true },
      )
      yield* Effect.yieldNow
      yield* TestClock.adjust('20 millis')
      expect(yield* Effect.flip(Fiber.join(replacement))).toBe('late')
      expect(log).toEqual(['late-closed'])
      expect(yield* Effect.flip(Fiber.join(parked))).toEqual(new Refused('unavailable'))
      expect(SubscriptionRef.getUnsafe(worker.status).state).toBe('unavailable')
    }),
  )
})

describe('SupervisedRpcWorker whileRespawning', () => {
  const respawning = (whileRespawning: 'queue' | 'refuse' | undefined, fake: Effect.Success<typeof makeFake>) =>
    SupervisedRpcWorker.make({
      spawn: fake.spawn,
      capacity: 4,
      respawn: true,
      ...(whileRespawning ? { whileRespawning } : {}),
      respawnDelay: () => Effect.succeed(Duration.seconds(1)),
      drainTimeout: '1 second',
      refused,
    })

  it.effect('refuses calls during the backoff by default and when set to refuse', () =>
    observeSleeps(sleeps =>
      Effect.gen(function* () {
        for (const mode of [undefined, 'refuse'] as const) {
          const fake = yield* makeFake
          const scope = yield* Scope.make()
          const worker = yield* respawning(mode, fake).pipe(Scope.provide(scope))
          yield* Deferred.succeed(fake.generation(0).fail, undefined)
          yield* sleeps.awaitSleep('1 second')
          expect(yield* Effect.flip(worker.use(client => Effect.succeed(client.number)))).toEqual(
            new Refused('unavailable'),
          )
          yield* Scope.close(scope, Exit.void)
        }
      }),
    ),
  )

  it.effect('queues calls admitted after a crash until the respawned generation serves them', () =>
    observeSleeps(sleeps =>
      Effect.gen(function* () {
        const fake = yield* makeFake
        const worker = yield* respawning('queue', fake)
        const inFlight = yield* Effect.forkChild(
          worker.use(() => Effect.never),
          { startImmediately: true },
        )
        yield* Deferred.succeed(fake.generation(0).fail, undefined)
        // The crashed generation's in-flight call still fails; it is never replayed.
        expect(yield* Effect.flip(Fiber.join(inFlight))).toEqual(new Refused('unavailable'))
        const queued = yield* Effect.forkChild(
          worker.use(client => Effect.succeed(client.number)),
          { startImmediately: true },
        )
        yield* sleeps.awaitSleep('1 second')
        expect(queued.pollUnsafe()).toBeUndefined()
        // A per-call override still refuses during the backoff.
        expect(
          yield* Effect.flip(worker.use(client => Effect.succeed(client.number), { whileRespawning: 'refuse' })),
        ).toEqual(new Refused('unavailable'))
        yield* TestClock.adjust('1 second')
        expect(yield* Fiber.join(queued)).toBe(2)
      }),
    ),
  )

  it.effect('fails queued calls when the respawn gives up', () =>
    observeSleeps(sleeps =>
      Effect.gen(function* () {
        const fake = yield* makeFake
        const worker = yield* respawning('queue', fake)
        yield* Ref.set(fake.bootFailures, 1)
        yield* Deferred.succeed(fake.generation(0).fail, undefined)
        yield* awaitState(worker.status, 'respawning')
        const queued = yield* Effect.forkChild(
          worker.use(client => Effect.succeed(client.number)),
          { startImmediately: true },
        )
        yield* sleeps.awaitSleep('1 second')
        yield* TestClock.adjust('1 second')
        expect(yield* Effect.flip(Fiber.join(queued))).toEqual(new Refused('unavailable'))
        expect(SubscriptionRef.getUnsafe(worker.status).state).toBe('unavailable')
      }),
    ),
  )

  it.effect('fails queued calls when the supervisor shuts down during the backoff', () =>
    observeSleeps(sleeps =>
      Effect.gen(function* () {
        const fake = yield* makeFake
        const scope = yield* Scope.make()
        const worker = yield* respawning('queue', fake).pipe(Scope.provide(scope))
        yield* Deferred.succeed(fake.generation(0).fail, undefined)
        yield* awaitState(worker.status, 'respawning')
        const queued = yield* Effect.forkChild(
          worker.use(client => Effect.succeed(client.number)),
          { startImmediately: true },
        )
        yield* sleeps.awaitSleep('1 second')
        yield* Scope.close(scope, Exit.void)
        expect(yield* Effect.flip(Fiber.join(queued))).toEqual(new Refused('unavailable'))
        expect(fake.generations).toHaveLength(1)
      }),
    ),
  )
})
