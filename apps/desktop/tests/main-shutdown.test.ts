import { describe, expect, it } from '@watchtower/test-support/effect'
import * as Cause from 'effect/Cause'
import * as Context from 'effect/Context'
import * as Deferred from 'effect/Deferred'
import * as Effect from 'effect/Effect'
import * as Exit from 'effect/Exit'
import * as Fiber from 'effect/Fiber'
import * as Layer from 'effect/Layer'
import * as ManagedRuntime from 'effect/ManagedRuntime'
import * as ChildProcess from 'effect/process/ChildProcess'
import * as ChildProcessSpawner from 'effect/process/ChildProcessSpawner'
import * as TestClock from 'effect/testing/TestClock'

import {
  closeMainResources,
  closeMainResourcesEffect,
  closePhase,
  MAIN_RESOURCE_BUDGETS,
  type MainResourcePhaseReport,
  MainResourcesUnconfirmed,
  shutdownPhaseRecord,
} from '../src/platform/electron/main/quit-coordinator.js'
import { guardSpawner, ShutdownGate } from '../src/platform/electron/main/shutdown-gate.js'

const snapshotStopped: Promise<MainResourcePhaseReport> = Promise.resolve({
  phase: 'harness-snapshot',
  outcome: 'confirmed',
  durationMs: 0,
})

describe('main resource shutdown', () => {
  it('keeps the runtime available for final worker events after the ledger MCP has stopped', async () => {
    const runtime = ManagedRuntime.make(Layer.empty)
    let finishWorker!: () => void
    const worker = new Promise<void>(resolve => {
      finishWorker = resolve
    })
    const order: string[] = []
    let workerStarted!: () => void
    const waiting = new Promise<void>(resolve => {
      workerStarted = resolve
    })
    const closing = closeMainResources({
      stopLedgerMcp: async () => {
        order.push('ledger-mcp')
      },
      harnessSnapshot: snapshotStopped,
      stopWorker: async () => {
        workerStarted()
        await worker
        order.push(runtime.runSync(Effect.succeed('worker-final-event')))
      },
      disposeRuntime: async () => {
        order.push('runtime')
        await runtime.dispose()
      },
    })
    await waiting
    expect(order).toEqual(['ledger-mcp'])
    finishWorker()
    await closing
    expect(order).toEqual(['ledger-mcp', 'worker-final-event', 'runtime'])
    expect(() => runtime.runSync(Effect.void)).toThrow('ManagedRuntime disposed')
  })

  it('still drains the worker and disposes once when another producer fails synchronously', async () => {
    let finishWorker!: () => void
    const worker = new Promise<void>(resolve => {
      finishWorker = resolve
    })
    const order: string[] = []
    let workerStarted!: () => void
    const waiting = new Promise<void>(resolve => {
      workerStarted = resolve
    })
    const closing = closeMainResources({
      stopLedgerMcp: () => {
        throw new Error('private producer failure')
      },
      harnessSnapshot: snapshotStopped,
      stopWorker: async () => {
        workerStarted()
        await worker
        order.push('worker')
      },
      disposeRuntime: async () => {
        order.push('runtime')
      },
    }).catch((error: unknown) => error)
    await waiting
    expect(order).toEqual([])
    finishWorker()
    const error = await closing
    expect(error).toBeInstanceOf(MainResourcesUnconfirmed)
    expect((error as MainResourcesUnconfirmed).unconfirmed).toMatchObject([{ phase: 'ledger-mcp', outcome: 'failed' }])
    expect(order).toEqual(['worker', 'runtime'])
  })

  it('bounds a stalled producer so the runtime still disposes inside the quit deadline', async () => {
    const order: string[] = []
    const started = performance.now()
    const closing = closeMainResources(
      {
        stopLedgerMcp: () => new Promise<void>(() => {}),
        harnessSnapshot: snapshotStopped,
        stopWorker: async () => {
          order.push('worker')
        },
        disposeRuntime: async () => {
          order.push('runtime')
        },
      },
      { producersMs: 30, runtimeMs: 1_000 },
    ).catch((error: unknown) => error)
    const error = await closing
    expect(error).toBeInstanceOf(MainResourcesUnconfirmed)
    expect((error as MainResourcesUnconfirmed).unconfirmed).toMatchObject([
      { phase: 'ledger-mcp', outcome: 'deadline' },
    ])
    expect(performance.now() - started).toBeLessThan(500)
    expect(order).toEqual(['worker', 'runtime'])
  })

  it.effect('a harness snapshot stop that outlasts the producer budget confirms inside its own budget', () =>
    Effect.gen(function* () {
      // The e2e occurrence: interrupted probes tore their process trees down for 4.3 seconds.
      const teardownMs = 4_300
      expect(teardownMs).toBeGreaterThan(MAIN_RESOURCE_BUDGETS.producersMs)
      const order: string[] = []
      const snapshot = yield* Effect.forkChild(
        closePhase(
          'harness-snapshot',
          Effect.sleep(teardownMs).pipe(Effect.andThen(Effect.sync(() => order.push('harness-snapshot')))),
          8_500,
        ),
      )
      const closing = yield* Effect.forkChild(
        closeMainResourcesEffect({
          ledgerMcp: Effect.void,
          harnessSnapshot: Fiber.join(snapshot),
          worker: Effect.void,
          runtime: Effect.sync(() => order.push('runtime')),
        }),
      )
      yield* TestClock.adjust(MAIN_RESOURCE_BUDGETS.producersMs)
      expect(order).toEqual([])
      yield* TestClock.adjust(teardownMs - MAIN_RESOURCE_BUDGETS.producersMs)
      const phases = yield* Fiber.join(closing)
      expect(order).toEqual(['harness-snapshot', 'runtime'])
      expect(phases).toEqual([
        { phase: 'ledger-mcp', outcome: 'confirmed', durationMs: 0 },
        { phase: 'harness-snapshot', outcome: 'confirmed', durationMs: teardownMs },
        { phase: 'worker', outcome: 'confirmed', durationMs: 0 },
        { phase: 'runtime', outcome: 'confirmed', durationMs: 0 },
      ])
    }),
  )

  it.effect('a phase that overruns its budget reports the deadline and how long it waited', () =>
    Effect.gen(function* () {
      const closing = yield* Effect.forkChild(closePhase('harness-snapshot', Effect.never, 8_500))
      yield* TestClock.adjust(8_499)
      expect(closing.pollUnsafe()).toBeUndefined()
      yield* TestClock.adjust(1)
      const report = yield* Fiber.join(closing)
      expect(report).toEqual({ phase: 'harness-snapshot', outcome: 'deadline', durationMs: 8_500 })
      expect(shutdownPhaseRecord(report, () => 'unused')).toEqual({
        level: 'error',
        fields: { op: 'harness-snapshot', durationMs: 8_500, outcome: 'failed', code: 'deadline' },
      })
    }),
  )

  it.effect('a failed phase records its error code and a confirmed one stays at debug level', () =>
    Effect.gen(function* () {
      const failure = new Error('worker refused')
      const failed = yield* closePhase('worker', Effect.fail(failure), 4_000)
      expect(failed).toEqual({ phase: 'worker', outcome: 'failed', durationMs: 0, error: failure })
      expect(shutdownPhaseRecord(failed, error => (error === failure ? 'refused' : 'other')).fields).toEqual({
        op: 'worker',
        durationMs: 0,
        outcome: 'failed',
        code: 'refused',
      })
      const confirmed = yield* closePhase('runtime', Effect.void, 6_000)
      expect(shutdownPhaseRecord(confirmed, () => 'unused')).toEqual({
        level: 'debug',
        fields: { op: 'runtime', durationMs: 0, outcome: 'success' },
      })
    }),
  )
})

const interruptedOnly = <A, E>(exit: Exit.Exit<A, E>): boolean =>
  Exit.isFailure(exit) && Cause.hasInterruptsOnly(exit.cause)

describe('shutdown gate', () => {
  it.effect('interrupts guarded work in flight when the quit begins and never starts guarded work after it', () =>
    Effect.gen(function* () {
      const gate = Context.get(yield* Layer.build(ShutdownGate.layer), ShutdownGate)
      const running = yield* Deferred.make<undefined>()
      const stopped: string[] = []
      const inFlight = yield* Effect.forkChild(
        gate.guard(
          Deferred.succeed(running, undefined).pipe(
            Effect.andThen(Effect.never),
            Effect.onInterrupt(() => Effect.sync(() => stopped.push('inspection'))),
          ),
        ),
      )
      yield* Deferred.await(running)
      expect(yield* gate.begun).toBe(false)

      yield* gate.begin
      expect(interruptedOnly(yield* Fiber.await(inFlight))).toBe(true)
      expect(stopped).toEqual(['inspection'])

      const started: string[] = []
      const refused = yield* Effect.exit(gate.guard(Effect.sync(() => started.push('probe'))))
      expect(interruptedOnly(refused)).toBe(true)
      expect(started).toEqual([])
      // Beginning twice is harmless.
      yield* gate.begin
      expect(yield* gate.begun).toBe(true)
    }),
  )

  it.effect('refuses every spawn once the quit has begun', () =>
    Effect.gen(function* () {
      const gate = Context.get(yield* Layer.build(ShutdownGate.layer), ShutdownGate)
      const spawned: string[] = []
      const spawner = guardSpawner(
        ChildProcessSpawner.make(command =>
          Effect.sync(() => {
            spawned.push(command._tag)
            return {} as ChildProcessSpawner.ChildProcessHandle
          }),
        ),
        gate,
      )
      yield* Effect.scoped(spawner.spawn(ChildProcess.make('agent', [])))
      expect(spawned).toHaveLength(1)

      yield* gate.begin
      const refused = yield* Effect.exit(Effect.scoped(spawner.spawn(ChildProcess.make('agent', ['--acp']))))
      expect(interruptedOnly(refused)).toBe(true)
      expect(spawned).toHaveLength(1)
    }),
  )
})
