import { Worker } from 'node:worker_threads'

import { WorkspaceStore } from '@watchtower/core/ports/workspace-store'
import { WORKSPACE_DATABASE_DAMAGED, WorkspaceStoreError } from '@watchtower/shared/schemas/workspace-store'
import * as Cause from 'effect/Cause'
import * as Context from 'effect/Context'
import * as DateTime from 'effect/DateTime'
import * as Effect from 'effect/Effect'
import * as Exit from 'effect/Exit'
import * as Fiber from 'effect/Fiber'
import * as Layer from 'effect/Layer'
import * as Scope from 'effect/Scope'
import * as SubscriptionRef from 'effect/SubscriptionRef'

import {
  WorkspaceWorkerStoreLive,
  type WorkspaceWorkerStoreOptions,
} from '@/platform/electron/workers/workspace/client.js'

const UNAVAILABLE = 'Workspace storage is unavailable.'
const CLEANUP_FAILED = 'Workspace worker cleanup did not complete.'

export interface WorkspaceWorkerSupervisorOptions extends WorkspaceWorkerStoreOptions {
  readonly maxReplacements?: number
  readonly restartWindowMs?: number
  readonly restartBackoffMs?: number
  /** Runs before closing a failed generation and before acquiring another writer. */
  readonly beforeReplace?: () => Effect.Effect<void, unknown>
}

export interface WorkspaceWorkerSupervisorStatus {
  readonly state: 'starting' | 'ready' | 'replacing' | 'unavailable' | 'stopped'
  readonly lastFailure: string | null
  /** Set when the worker could not open the store because its file is damaged. Opening is not retried then. */
  readonly damaged?: true
}

export class WorkspaceWorkerSupervisor extends Context.Service<
  WorkspaceWorkerSupervisor,
  {
    readonly store: WorkspaceStore['Service']
    readonly ownerEpoch: SubscriptionRef.SubscriptionRef<number | undefined>
    readonly status: SubscriptionRef.SubscriptionRef<WorkspaceWorkerSupervisorStatus>
  }
>()('watchtower/platform/electron/WorkspaceWorkerSupervisor') {}

interface Generation {
  readonly scope: Scope.Closeable
  readonly failed: Promise<void>
  readonly fail: () => void
  store: WorkspaceStore['Service'] | undefined
  closing: boolean
}

const unavailable = (): WorkspaceStoreError =>
  new WorkspaceStoreError({ code: 'database-unavailable', message: UNAVAILABLE })

const damagedStore = (): WorkspaceStoreError =>
  new WorkspaceStoreError({ code: 'database-damaged', message: WORKSPACE_DATABASE_DAMAGED })

/** The worker reported a damaged store file: a new worker would fail the same way, so it is never retried. */
const isDamaged = (cause: Cause.Cause<unknown>): boolean => {
  const error = Cause.findErrorOption(cause)
  return error._tag === 'Some' && error.value instanceof WorkspaceStoreError && error.value.code === 'database-damaged'
}

const damagedStatus: WorkspaceWorkerSupervisorStatus = {
  state: 'unavailable',
  lastFailure: WORKSPACE_DATABASE_DAMAGED,
  damaged: true,
}

export const WorkspaceWorkerSupervisorLive = (options: WorkspaceWorkerSupervisorOptions) =>
  Layer.effect(
    WorkspaceWorkerSupervisor,
    Effect.gen(function* () {
      const maxReplacements = options.maxReplacements ?? 3
      const restartWindowMs = options.restartWindowMs ?? 60_000
      const restartBackoffMs = options.restartBackoffMs ?? 250
      if (
        !Number.isSafeInteger(maxReplacements) ||
        maxReplacements < 0 ||
        !Number.isSafeInteger(restartWindowMs) ||
        restartWindowMs <= 0 ||
        !Number.isSafeInteger(restartBackoffMs) ||
        restartBackoffMs <= 0
      ) {
        return yield* Effect.fail(
          new WorkspaceStoreError({ code: 'invalid-data', message: 'Workspace supervisor options are invalid.' }),
        )
      }

      const status = yield* SubscriptionRef.make<WorkspaceWorkerSupervisorStatus>({
        state: 'starting',
        lastFailure: null,
      })
      const ownerEpoch = yield* SubscriptionRef.make<number | undefined>(undefined)
      let current: Generation | undefined
      let stopping = false
      let cleanupFailureCause: Cause.Cause<unknown> | undefined
      let monitor: Fiber.Fiber<void> | undefined

      const closeGeneration = Effect.fn('WorkspaceWorkerSupervisor.closeGeneration')(function* (
        generation: Generation,
      ) {
        generation.closing = true
        yield* Scope.close(generation.scope, Exit.void).pipe(
          Effect.tapCause(cause =>
            Effect.sync(() => {
              cleanupFailureCause ??= cause
            }),
          ),
        )
      })

      yield* Effect.addFinalizer(() =>
        Effect.gen(function* () {
          stopping = true
          if (monitor) yield* Fiber.interrupt(monitor)
          const closed = current ? yield* Effect.exit(closeGeneration(current)) : Exit.void
          yield* SubscriptionRef.set(status, {
            state: 'stopped' as const,
            lastFailure: cleanupFailureCause ? CLEANUP_FAILED : (yield* SubscriptionRef.get(status)).lastFailure,
          })
          if (Exit.isFailure(closed)) return yield* Effect.failCause(closed.cause)
          if (cleanupFailureCause) return yield* Effect.failCause(cleanupFailureCause).pipe(Effect.orDie)
        }),
      )

      const openGeneration = Effect.fn('WorkspaceWorkerSupervisor.openGeneration')(function* () {
        const scope = yield* Scope.make()
        let fail!: () => void
        const failed = new Promise<void>(resolve => {
          fail = resolve
        })
        const generation: Generation = { scope, failed, fail, store: undefined, closing: false }
        current = generation
        const removeListeners: Array<() => void> = []
        yield* Scope.addFinalizer(
          scope,
          Effect.sync(() => {
            for (const remove of removeListeners) remove()
          }),
        )
        const context = yield* Layer.buildWithScope(
          WorkspaceWorkerStoreLive({
            ...options,
            workerFactory: (path, data) => {
              const worker = options.workerFactory
                ? options.workerFactory(path, data)
                : new Worker(path, { workerData: data })
              const onFailure = () => {
                if (!stopping && !generation.closing) fail()
              }
              worker.on('error', onFailure)
              worker.on('exit', onFailure)
              removeListeners.push(() => {
                worker.off('error', onFailure)
                worker.off('exit', onFailure)
              })
              return worker
            },
          }),
          scope,
        ).pipe(
          Effect.tapCause(cause =>
            Effect.sync(() => {
              // Acquisition can fail before the client's release finalizer exists.
              // Only confirmed cleanup permits opening another writer.
              const unconfirmed = cause.reasons.some(reason => {
                let error: unknown
                if (Cause.isFailReason(reason)) error = reason.error
                else if (Cause.isDieReason(reason)) error = reason.defect
                return (
                  error instanceof WorkspaceStoreError &&
                  error.code === 'database-unavailable' &&
                  error.message === CLEANUP_FAILED
                )
              })
              if (unconfirmed) cleanupFailureCause ??= cause
            }),
          ),
        )
        generation.store = Context.get(context, WorkspaceStore)
        const recoveredAt = DateTime.formatIso(yield* DateTime.now)
        const acquisition = yield* generation.store.acquireOwnerEpoch(recoveredAt)
        yield* SubscriptionRef.set(ownerEpoch, acquisition.ownerEpoch)
        yield* SubscriptionRef.set(status, { state: 'ready', lastFailure: null })
      })

      let opened = yield* Effect.exit(openGeneration())
      if (Exit.isFailure(opened)) {
        const canRetry = (cause: Cause.Cause<unknown>) => {
          const error = Cause.findErrorOption(cause)
          return (
            error._tag === 'Some' &&
            error.value instanceof WorkspaceStoreError &&
            error.value.code === 'database-unavailable'
          )
        }
        let attempts = 0
        while (Exit.isFailure(opened) && canRetry(opened.cause) && attempts < maxReplacements && !cleanupFailureCause) {
          const failedGeneration = current
          if (failedGeneration) {
            const closed = yield* Effect.exit(closeGeneration(failedGeneration))
            current = undefined
            if (Exit.isFailure(closed)) break
          }
          attempts += 1
          yield* SubscriptionRef.set(status, { state: 'replacing', lastFailure: UNAVAILABLE })
          yield* Effect.sleep(restartBackoffMs)
          opened = yield* Effect.exit(openGeneration())
        }
        if (Exit.isFailure(opened)) {
          if (current) {
            yield* closeGeneration(current)
            current = undefined
          }
          yield* SubscriptionRef.set(
            status,
            !cleanupFailureCause && isDamaged(opened.cause)
              ? damagedStatus
              : { state: 'unavailable' as const, lastFailure: cleanupFailureCause ? CLEANUP_FAILED : UNAVAILABLE },
          )
        }
      }

      const store = new Proxy({} as WorkspaceStore['Service'], {
        get: (_target, key) => {
          if (typeof key !== 'string' || key === 'then' || key in Object.prototype) return undefined
          return (...args: ReadonlyArray<unknown>) =>
            Effect.suspend(() => {
              const generation = current
              const state = SubscriptionRef.getUnsafe(status)
              if (stopping || state.state !== 'ready' || !generation?.store)
                return Effect.fail(!stopping && state.damaged ? damagedStore() : unavailable())
              const operation: unknown = Reflect.get(generation.store, key)
              if (typeof operation !== 'function')
                return Effect.fail(
                  new WorkspaceStoreError({ code: 'invalid-data', message: 'Unknown workspace operation.' }),
                )
              return (operation as (...args: ReadonlyArray<unknown>) => Effect.Effect<unknown, WorkspaceStoreError>)(
                ...args,
              ).pipe(
                Effect.tapError(error =>
                  Effect.sync(() => {
                    if (error.code === 'database-unavailable' && error.message === UNAVAILABLE) generation.fail()
                  }),
                ),
              )
            })
        },
      })

      if (current) {
        monitor = yield* Effect.forkScoped(
          Effect.gen(function* () {
            let attempts: Array<number> = []
            while (!stopping && current) {
              const generation = current
              yield* Effect.promise(() => generation.failed)
              if (stopping) return
              yield* SubscriptionRef.set(status, { state: 'replacing', lastFailure: UNAVAILABLE })
              const fenced = options.beforeReplace ? yield* Effect.exit(options.beforeReplace()) : Exit.void
              const closed = yield* Effect.exit(closeGeneration(current))
              if (Exit.isFailure(closed)) {
                yield* SubscriptionRef.set(status, { state: 'unavailable', lastFailure: CLEANUP_FAILED })
                return
              }
              current = undefined
              if (Exit.isFailure(fenced)) {
                yield* SubscriptionRef.set(status, { state: 'unavailable', lastFailure: UNAVAILABLE })
                return
              }
              while (!stopping) {
                const now = DateTime.toEpochMillis(yield* DateTime.now)
                attempts = attempts.filter(time => now - time < restartWindowMs)
                if (attempts.length >= maxReplacements) {
                  yield* SubscriptionRef.set(status, { state: 'unavailable', lastFailure: UNAVAILABLE })
                  return
                }
                attempts.push(now)
                yield* Effect.sleep(restartBackoffMs)
                const replacement = yield* Effect.exit(openGeneration())
                if (Exit.isSuccess(replacement)) break
                if (current) {
                  const cleanup = yield* Effect.exit(closeGeneration(current))
                  if (Exit.isFailure(cleanup) || cleanupFailureCause) {
                    yield* SubscriptionRef.set(status, { state: 'unavailable', lastFailure: CLEANUP_FAILED })
                    return
                  }
                }
                current = undefined
                if (isDamaged(replacement.cause)) {
                  yield* SubscriptionRef.set(status, damagedStatus)
                  return
                }
              }
            }
          }),
        )
      }
      return WorkspaceWorkerSupervisor.of({ store, ownerEpoch, status })
    }),
  )

export const WorkspaceStoreFromSupervisor = Layer.effect(
  WorkspaceStore,
  Effect.map(WorkspaceWorkerSupervisor, supervisor => supervisor.store),
)
