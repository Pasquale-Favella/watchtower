import type { Worker } from 'node:worker_threads'

import { workerRpcProtocolLayer } from '@watchtower/infrastructure/runtime/supervised-rpc-worker'
import {
  WORKER_REQUEST_CAPACITY,
  type WorkerEvent,
  WorkerRpcError,
  WorkerRpcGroup,
  type WorkerRpcSuccess,
} from '@watchtower/shared/rpc/worker'
import * as Cause from 'effect/Cause'
import * as Context from 'effect/Context'
import * as Deferred from 'effect/Deferred'
import * as Effect from 'effect/Effect'
import * as Exit from 'effect/Exit'
import * as Fiber from 'effect/Fiber'
import * as Layer from 'effect/Layer'
import { RpcClient } from 'effect/rpc'
import type { RpcClientError } from 'effect/rpc/RpcClientError'
import * as Scope from 'effect/Scope'
import * as Stream from 'effect/Stream'

type GeneratedWorkerRpcClient = RpcClient.FromGroup<typeof WorkerRpcGroup, RpcClientError>
type UnaryTag = Exclude<keyof GeneratedWorkerRpcClient, 'worker:events' | 'worker:ready'>

type UnwrapSuccess<T> = T extends WorkerRpcSuccess<infer A> ? A : never
type WorkerRpcClientFacade = {
  [Tag in UnaryTag]: GeneratedWorkerRpcClient[Tag] extends (
    ...args: infer Args
  ) => Effect.Effect<infer A, infer E, infer R>
    ? (...args: Args) => Effect.Effect<UnwrapSuccess<A>, E, R>
    : never
}

/** Typed operation methods whose results are released only after the event
 * stream has applied the watermark in the worker's success envelope. */
export type WorkerRpcClient = WorkerRpcClientFacade

export interface WorkerRpcTransport {
  /** Succeeds once the event subscription barrier and the worker's readiness
   * acknowledgement have both been applied; fails with the generation failure. */
  readonly ready: Effect.Effect<void, WorkerRpcError>
  readonly client: WorkerRpcClient
}

export interface OpenWorkerRpcTransportOptions {
  readonly onEvent: (event: WorkerEvent) => void
  readonly onFailure: (error: WorkerRpcError) => void
}

interface AppliedWaiter {
  readonly sequence: number
  readonly resume: (effect: Effect.Effect<undefined, WorkerRpcError>) => void
}

function workerFailure(code: WorkerRpcError['code']): WorkerRpcError {
  return new WorkerRpcError({ code, message: 'The database worker operation failed.' })
}

function safeWorkerFailure(cause: unknown, initializing: boolean): WorkerRpcError {
  if (!Cause.isCause(cause)) return workerFailure(initializing ? 'initialization-failed' : 'unavailable')
  const error = Cause.findErrorOption(cause)
  if (error._tag === 'Some' && error.value instanceof WorkerRpcError) return error.value
  return workerFailure(initializing ? 'initialization-failed' : 'unavailable')
}

// The lifetime event stream holds one pool lease until the generation
// closes. Reserve three slots beyond ordinary admitted calls for the stream,
// cooperative abort, and shutdown control operations.
const protocolLayer = (worker: Worker) =>
  workerRpcProtocolLayer(worker, { concurrency: WORKER_REQUEST_CAPACITY + 3, owner: 'db-worker' })

/** Adapt one supervisor-owned native Worker to the typed db-worker contract.
 * Succeeds once the typed client exists; `ready` then reports the readiness
 * handshake. The transport lives in the caller's scope: closing it interrupts
 * the event consumer and closes the RPC protocol. A generation failure (native
 * `error`/`exit`, a broken event stream, a failed handshake) is reported once
 * through `onFailure` and closes the protocol at once. This function never
 * constructs, replaces, or terminates a native Worker. */
export const openWorkerRpcTransport = Effect.fnUntraced(function* (
  worker: Worker,
  options: OpenWorkerRpcTransportOptions,
) {
  const scope = yield* Effect.scope
  const startup = Deferred.makeUnsafe<WorkerRpcClient, WorkerRpcError>()
  const ready = Deferred.makeUnsafe<undefined, WorkerRpcError>()
  const eventBarrier = Deferred.makeUnsafe<undefined, WorkerRpcError>()
  /** Completed by a generation failure or by closing the transport: ends the
   * generation fiber, whose scope owns the protocol and the raw client. */
  const stop = Deferred.makeUnsafe<undefined>()
  const applied = new Set<AppliedWaiter>()

  let appliedSequence = -1
  let generationFailure: WorkerRpcError | null = null
  let eventBarrierReady = false
  let readySettled = false
  let closing = false
  let failureReported = false

  const settleApplied = (): void => {
    for (const waiter of applied) {
      if (waiter.sequence > appliedSequence) continue
      applied.delete(waiter)
      waiter.resume(Effect.succeed(undefined))
    }
  }

  const failWaiters = (error: WorkerRpcError): void => {
    for (const waiter of applied) waiter.resume(Effect.fail(error))
    applied.clear()
  }

  /** Synchronous, so the native Worker callbacks can call it too. */
  const failGeneration = (error: WorkerRpcError): void => {
    if (closing || generationFailure) return
    generationFailure = error
    // Report before completing the deferreds: a waiter they resume may run
    // synchronously and must already see the failure reported.
    if (!failureReported) {
      failureReported = true
      try {
        options.onFailure(error)
      } catch {
        // Reporting cannot interfere with worker scope cleanup.
      }
    }
    Deferred.doneUnsafe(startup, Exit.fail(error))
    Deferred.doneUnsafe(eventBarrier, Exit.fail(error))
    Deferred.doneUnsafe(ready, Exit.fail(error))
    failWaiters(error)
    Deferred.doneUnsafe(stop, Exit.succeed(undefined))
  }

  const lostWorker = (): WorkerRpcError => workerFailure(readySettled ? 'unavailable' : 'initialization-failed')

  const waitApplied = (sequence: number): Effect.Effect<undefined, WorkerRpcError> =>
    Effect.callback<undefined, WorkerRpcError>((resume, signal) => {
      if (generationFailure) {
        resume(Effect.fail(generationFailure))
        return
      }
      if (sequence <= appliedSequence) {
        resume(Effect.succeed(undefined))
        return
      }
      const waiter = { sequence, resume }
      applied.add(waiter)
      const remove = (): void => {
        applied.delete(waiter)
        signal.removeEventListener('abort', remove)
      }
      signal.addEventListener('abort', remove, { once: true })
      return Effect.sync(remove)
    })

  const onError = (): void => failGeneration(lostWorker())
  const onExit = (): void => {
    if (!closing) failGeneration(lostWorker())
  }
  const detach = Effect.sync(() => {
    worker.off('error', onError)
    worker.off('exit', onExit)
  })
  worker.on('error', onError)
  worker.on('exit', onExit)
  yield* Scope.addFinalizer(scope, detach)

  const generation = Effect.gen(function* () {
    const protocol = yield* Layer.build(protocolLayer(worker))
    const rawClient = yield* RpcClient.make(WorkerRpcGroup).pipe(
      Effect.provideService(RpcClient.Protocol, Context.get(protocol, RpcClient.Protocol)),
    )

    const client = new Proxy({} as WorkerRpcClient, {
      get(_target, key: string) {
        const call = rawClient[key as keyof GeneratedWorkerRpcClient]
        if (typeof call !== 'function' || key === 'worker:events' || key === 'worker:ready') return undefined
        return (...args: ReadonlyArray<unknown>) =>
          Effect.flatMap(Deferred.await(ready), () => {
            const operation = call as (
              ...input: ReadonlyArray<unknown>
            ) => Effect.Effect<WorkerRpcSuccess<unknown>, RpcClientError | WorkerRpcError>
            const request = Effect.suspend(() => operation(...args)).pipe(
              Effect.catch(error =>
                error instanceof WorkerRpcError && error.eventSequence !== undefined
                  ? Effect.flatMap(waitApplied(error.eventSequence), () => Effect.fail(error))
                  : Effect.fail(error),
              ),
            )
            return Effect.flatMap(request, result => Effect.as(waitApplied(result.eventSequence), result.value))
          })
      },
    })
    yield* Deferred.succeed(startup, client)

    const consumeEvents = rawClient['worker:events'](undefined).pipe(
      Stream.runForEach(event =>
        Effect.suspend(() => {
          if (!eventBarrierReady) {
            if (event.sequence !== 0 || event.event.event !== 'worker:events-ready')
              return Effect.fail(workerFailure('unavailable'))
            eventBarrierReady = true
            appliedSequence = 0
            settleApplied()
            Deferred.doneUnsafe(eventBarrier, Exit.succeed(undefined))
            return Effect.void
          }
          if (event.sequence !== appliedSequence + 1 || event.event.event === 'worker:events-ready')
            return Effect.fail(workerFailure('unavailable'))
          try {
            options.onEvent(event.event)
          } catch {
            return Effect.fail(workerFailure('unavailable'))
          }
          appliedSequence = event.sequence
          settleApplied()
          return Effect.void
        }),
      ),
      Effect.catchCause(cause => Effect.sync(() => failGeneration(safeWorkerFailure(cause, !readySettled)))),
      Effect.ensuring(
        Effect.sync(() => {
          if (!closing && !generationFailure) failGeneration(lostWorker())
        }),
      ),
    )
    yield* Effect.forkScoped(consumeEvents, { startImmediately: true })

    yield* Deferred.await(eventBarrier)
    const readyAck = yield* rawClient['worker:ready'](undefined)
    yield* waitApplied(readyAck.eventSequence)
    readySettled = true
    yield* Deferred.succeed(ready, undefined)
    return yield* Effect.never
  }).pipe(
    // Preserve a typed readiness failure before scope teardown interrupts
    // the event consumer and could replace it with a generic close failure.
    Effect.catchCause(cause =>
      Effect.sync(() => failGeneration(safeWorkerFailure(cause, !readySettled))).pipe(
        Effect.andThen(Effect.failCause(cause)),
      ),
    ),
    Effect.raceFirst(Deferred.await(stop)),
    Effect.scoped,
    Effect.onExit(exit =>
      Effect.sync(() => {
        if (Exit.isFailure(exit)) failGeneration(safeWorkerFailure(exit.cause, !readySettled))
        else if (!closing && !generationFailure) failGeneration(lostWorker())
      }),
    ),
  )

  const fiber = yield* Effect.forkIn(generation, scope, { startImmediately: true })
  // Runs before the fork's own interruption: a closing transport is not a
  // generation failure, so neither the consumer nor the native exit reports one.
  yield* Scope.addFinalizer(
    scope,
    Effect.suspend(() => {
      closing = true
      Deferred.doneUnsafe(stop, Exit.succeed(undefined))
      return Fiber.interrupt(fiber)
    }),
  )

  const client = yield* Deferred.await(startup).pipe(
    // A failed open returns no handle: drain the partial generation first.
    Effect.tapError(() => Fiber.interrupt(fiber).pipe(Effect.andThen(detach))),
  )
  return { ready: Deferred.await(ready), client } satisfies WorkerRpcTransport
})
