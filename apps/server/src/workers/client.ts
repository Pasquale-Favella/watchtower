import { Worker } from 'node:worker_threads'

import {
  type SupervisedGeneration,
  SupervisedRpcWorker,
  type SupervisedRpcWorker as SupervisedRpcWorkerHandle,
} from '@watchtower/infrastructure/runtime/supervised-rpc-worker'
import { WORKER_REQUEST_CAPACITY } from '@watchtower/shared/rpc/worker'
import * as Cause from 'effect/Cause'
import * as Context from 'effect/Context'
import * as Deferred from 'effect/Deferred'
import * as Duration from 'effect/Duration'
import * as Effect from 'effect/Effect'
import * as Exit from 'effect/Exit'
import * as Fiber from 'effect/Fiber'
import * as Option from 'effect/Option'
import * as Scope from 'effect/Scope'

import { type DbWorkerRpc, makeDbWorkerRpc } from './db-worker.js'
import type { DbWorkerData, DbWorkerEvent } from './protocol.js'
import {
  type DbWorkerCall,
  type DbWorkerResult,
  type DbWorkerTag,
  readFlightKey,
  sendWorkerCall,
} from './rpc-operations.js'
import { openWorkerRpcTransport } from './rpc-transport.js'

/**
 * A worker that fails to boot is never respawned: that would be a hot loop. One that exits after
 * becoming ready is replaced with backoff; its in-flight requests reject and are never replayed,
 * because writes must not run twice, while later ones wait for the replacement. Identical reads in
 * flight share one execution (ADR 0023).
 */
/** Structural, so tests can inject a fake port. */
export interface DbWorkerPort {
  postMessage(message: unknown): void
  on(event: string, listener: (...args: unknown[]) => void): unknown
  terminate(): Promise<unknown>
}

export type DbWorkerFactory = (scriptPath: string, workerData: DbWorkerData) => DbWorkerPort

export interface DbWorkerTransport {
  readonly request: (call: DbWorkerCall) => Effect.Effect<unknown, unknown>
}

export interface DbWorkerTransportCallbacks {
  readonly onEvent: (event: DbWorkerEvent) => void
  readonly onFailure: (error: Error) => void
}

/**
 * Succeeds once the worker owns the ledger. Closing the scope closes the transport only: the client
 * terminates the native worker.
 */
export type DbWorkerTransportFactory = (
  worker: DbWorkerPort,
  callbacks: DbWorkerTransportCallbacks,
) => Effect.Effect<DbWorkerTransport, Error, Scope.Scope>

export interface DbWorkerClientOptions {
  /** Services for the client's fibers, such as a test Clock. */
  readonly services?: Context.Context<never>
  readonly respawnDelay?: (attempt: number) => Effect.Effect<Duration.Duration>
}

const toError = (cause: unknown): Error => (cause instanceof Error ? cause : new Error(String(cause)))

const squashToError = (cause: Cause.Cause<unknown>): Error => toError(Cause.squash(cause))

const defaultFactory: DbWorkerFactory = (scriptPath, workerData) => {
  const worker = new Worker(scriptPath, { workerData })
  const terminate = worker.terminate.bind(worker)
  let termination: Promise<number> | undefined
  // Terminates once: the supervisor deadline and the adapter finalizer both reach this, also after
  // a protocol failure.
  worker.terminate = () => (termination ??= terminate())
  return worker
}

const defaultTransportFactory: DbWorkerTransportFactory = (worker, callbacks) =>
  Effect.gen(function* () {
    if (!(worker instanceof Worker))
      return yield* Effect.fail(new Error('The worker RPC transport requires a native Worker.'))
    const transport = yield* openWorkerRpcTransport(worker, {
      onEvent: event => {
        if (event.event !== 'worker:events-ready') callbacks.onEvent(event)
      },
      onFailure: callbacks.onFailure,
    })
    yield* transport.ready
    return { request: call => sendWorkerCall(transport.client, call) } satisfies DbWorkerTransport
  })

export {
  nextRespawnAttempt,
  RESPAWN_BACKOFF_BASE_MS,
  RESPAWN_BACKOFF_CAP_MS,
  RESPAWN_BACKOFF_RESET_AFTER_MS,
  respawnBackoffDelayForAttempt,
  respawnBackoffSchedule,
} from '@watchtower/infrastructure/runtime/supervised-rpc-worker'

/**
 * Past this, the worker thread is killed and replaced: no request may reach a replacement while the
 * old worker can still write.
 */
export const SCAN_ABORT_DRAIN_TIMEOUT_MS = 2_000
export const DB_WORKER_REQUEST_CAPACITY = WORKER_REQUEST_CAPACITY
/** Extra slots so the abort and the shutdown never wait behind a full request window. */
const CONTROL_REQUEST_SLOTS = 2
const SUPERVISOR_DRAIN_TIMEOUT_MS = 2_000

const SHUTDOWN_CALL: DbWorkerCall<'worker:shutdown'> = { tag: 'worker:shutdown', payload: undefined }
const SCAN_ABORT_CALL: DbWorkerCall<'scan:abort'> = { tag: 'scan:abort', payload: undefined }

/** Broadcasts after which a read dispatched earlier may carry an old value. */
const STALE_READ_EVENTS: ReadonlySet<DbWorkerEvent['event']> = new Set<DbWorkerEvent['event']>([
  'store:changed',
  'config:changed',
  'currency:changed',
  'ledger:reset',
])

/** They change what a read returns, but a broadcast would only make every window refetch. */
const UNANNOUNCED_WRITES: ReadonlySet<DbWorkerTag> = new Set<DbWorkerTag>([
  'cadence:set',
  'currency:set',
  'ledger-mcp:startup:set',
  'skills:dismiss',
])

const shutDown = (): Error => new Error('data worker shut down')

/** Refused by the supervisor; callers get the failure that made the worker unavailable instead. */
class DbWorkerUnavailable {
  readonly _tag = 'DbWorkerUnavailable'
}

interface DbWorkerGeneration {
  /** Fails when this generation fails. */
  readonly request: (call: DbWorkerCall) => Effect.Effect<unknown, unknown>
  /** Started once and shared by every caller. */
  readonly terminate: Effect.Effect<void, Error>
  /** Ignores this generation's events from now on. */
  readonly retire: () => void
  /** The first failure wins; in-flight requests fail with it. */
  readonly fail: (error: Error) => void
}

interface AbortFlight {
  readonly fiber: Fiber.Fiber<unknown, unknown>
  readonly generation: DbWorkerGeneration
}

type DbWorkerSupervisor = SupervisedRpcWorkerHandle<DbWorkerGeneration, never, DbWorkerUnavailable, Error>

export class DbWorkerClient {
  private readonly run: <A, E>(effect: Effect.Effect<A, E>, options?: Effect.RunOptions) => Promise<A>
  private readonly scope: Scope.Closeable = Scope.makeUnsafe()
  private readonly supervisor = Deferred.makeUnsafe<DbWorkerSupervisor, Error>()
  private readonly released = Deferred.makeUnsafe<undefined>()
  private readonly boot: Fiber.Fiber<unknown, unknown>
  private stopping = false
  private teardown: Deferred.Deferred<undefined> | null = null
  private inflightReads = new Map<string, Promise<unknown>>()
  private admittedRequests = 0
  private abortFlight: AbortFlight | null = null
  /** A failed recovery stays here and keeps the client closed. */
  private recovery: Deferred.Deferred<undefined, unknown> | null = null
  /** Reported to refused calls. */
  private lastFailure: Error | null = null
  /** Advances when an in-flight read may have become stale. */
  private dataRevision = 0
  private eventListeners = new Set<(event: DbWorkerEvent) => void>()
  private replacementListeners = new Set<() => void>()
  /** Resolves when the worker owns the ledger; rejects on boot failure. */
  readonly ready: Promise<void>
  readonly rpc: DbWorkerRpc = makeDbWorkerRpc(call => this.dispatch(call))

  /** Owns its own lifetime until `shutdown`; `DbWorkerClient.make` ties it to a scope instead. */
  constructor(
    private readonly init: DbWorkerData,
    private readonly scriptPath: string,
    private readonly spawnWorker: DbWorkerFactory = defaultFactory,
    private readonly makeTransport: DbWorkerTransportFactory = defaultTransportFactory,
    options: DbWorkerClientOptions = {},
  ) {
    const services = options.services ?? Context.empty()
    this.run = Effect.runPromiseWith(services)
    const supervise = SupervisedRpcWorker.make<DbWorkerGeneration, never, Error, DbWorkerUnavailable>({
      spawn: () => this.openGeneration(),
      capacity: DB_WORKER_REQUEST_CAPACITY + CONTROL_REQUEST_SLOTS,
      overflow: 'wait',
      respawn: true,
      // A transient crash must not surface as failed reads: calls wait for the respawned worker.
      whileRespawning: 'queue',
      ...(options.respawnDelay ? { respawnDelay: options.respawnDelay } : {}),
      drainTimeout: Duration.millis(SUPERVISOR_DRAIN_TIMEOUT_MS),
      refused: () => new DbWorkerUnavailable(),
      onReplaced: Effect.sync(() => this.notifyReplaced()),
    })
    this.boot = Effect.runForkWith(services)(
      supervise.pipe(
        Scope.provide(this.scope),
        Effect.onExit(exit =>
          Deferred.done(this.supervisor, Exit.isSuccess(exit) ? exit : Exit.fail(squashToError(exit.cause))),
        ),
      ),
    )
    this.ready = this.run(Effect.asVoid(Deferred.await(this.supervisor)))
    // Avoids an unhandled rejection: `await client.ready` still sees the boot failure.
    this.ready.catch(() => {})
  }

  /** Its fibers run with the caller's services. */
  static make(
    init: DbWorkerData,
    scriptPath: string,
    options: {
      readonly spawnWorker?: DbWorkerFactory
      readonly makeTransport?: DbWorkerTransportFactory
      readonly respawnDelay?: (attempt: number) => Effect.Effect<Duration.Duration>
    } = {},
  ): Effect.Effect<DbWorkerClient, never, Scope.Scope> {
    return Effect.flatMap(Effect.context<never>(), services =>
      Effect.acquireRelease(
        Effect.sync(
          () =>
            new DbWorkerClient(init, scriptPath, options.spawnWorker, options.makeTransport, {
              services,
              ...(options.respawnDelay ? { respawnDelay: options.respawnDelay } : {}),
            }),
        ),
        client => client.shutdownEffect(),
      ),
    )
  }

  /** The scope's finalizers close the transport, then terminate the thread. */
  private openGeneration(): Effect.Effect<SupervisedGeneration<DbWorkerGeneration>, Error, Scope.Scope> {
    return Effect.gen({ self: this }, function* () {
      const worker = yield* Effect.try({ try: () => this.spawnWorker(this.scriptPath, this.init), catch: toError })
      const failure = yield* Deferred.make<never, Error>()
      let ready = false
      let retired = false
      let exited = false
      const fail = (error: Error): void => {
        if (Deferred.doneUnsafe(failure, Exit.fail(error))) this.lastFailure = error
      }
      worker.on('error', (raw: unknown) => fail(raw instanceof Error ? raw : new Error('The database worker failed.')))
      worker.on('exit', (raw: unknown) => {
        exited = true
        fail(
          new Error(
            ready
              ? `data worker exited unexpectedly (code ${String(raw)})`
              : // Never became ready: report the boot error.
                `data worker failed to start (exit ${String(raw)})`,
          ),
        )
      })
      let termination: Promise<void> | undefined
      // terminate() resolves only after the isolate has exited, so no write can happen after it.
      const terminate = Effect.tryPromise({
        try: () =>
          (termination ??= Promise.resolve()
            .then(() => worker.terminate())
            .then(() => undefined)),
        catch: toError,
      })
      // Runs after the transport closed; a worker that already exited is not terminated.
      yield* Effect.addFinalizer(() => (exited ? Effect.void : Effect.ignore(terminate)))
      const transport = yield* this.makeTransport(worker, {
        onEvent: event => {
          if (!retired && !Deferred.isDoneUnsafe(failure)) this.deliver(event)
        },
        onFailure: fail,
      }).pipe(
        Effect.raceFirst(Deferred.await(failure)),
        Effect.tapError(error => Effect.sync(() => fail(error))),
      )
      ready = true
      const generation: DbWorkerGeneration = {
        request: call => Effect.raceFirst(transport.request(call), Deferred.await(failure)),
        terminate,
        retire: () => {
          retired = true
        },
        fail,
      }
      return { client: generation, failed: Effect.ignore(Deferred.await(failure)) }
    })
  }

  private deliver(event: DbWorkerEvent): void {
    if (STALE_READ_EVENTS.has(event.event)) this.dataRevision++
    this.emitEvent(event)
  }

  private notifyReplaced(): void {
    if (this.stopping) return
    this.dataRevision++
    for (const listener of this.replacementListeners) listener()
  }

  private send(call: DbWorkerCall, beforeDispatch?: () => void): Effect.Effect<unknown, unknown> {
    const control = call.tag === 'worker:shutdown'
    // Graceful shutdown never waits for a respawn: a crashed worker has nothing to close.
    const response = this.withGeneration(control, control ? 'refuse' : 'queue', generation => {
      beforeDispatch?.()
      return generation.request(call)
    })
    if (!UNANNOUNCED_WRITES.has(call.tag)) return response
    // Also after a failure, which can follow the commit.
    return Effect.ensuring(
      response,
      Effect.sync(() => {
        this.dataRevision++
      }),
    )
  }

  /**
   * After a crash this waits for the respawn unless `whileRespawning` refuses. Once shutdown began,
   * only a `control` operation may run.
   */
  private withGeneration<A>(
    control: boolean,
    whileRespawning: 'queue' | 'refuse',
    use: (generation: DbWorkerGeneration) => Effect.Effect<A, unknown>,
  ): Effect.Effect<A, unknown> {
    const closed = (): boolean => this.stopping && !control
    const unavailable = (): Error =>
      closed() ? shutDown() : (this.lastFailure ?? new Error('data worker unavailable'))
    const request = (supervisor: DbWorkerSupervisor) =>
      supervisor.use(generation => Effect.suspend(() => (closed() ? Effect.fail(shutDown()) : use(generation))), {
        whileRespawning,
      })
    return Effect.suspend(() => {
      if (closed()) return Effect.fail(shutDown())
      return Deferred.await(this.supervisor).pipe(
        Effect.flatMap(request),
        Effect.catchIf(
          (error): error is DbWorkerUnavailable => error instanceof DbWorkerUnavailable,
          () => Effect.fail(unavailable()),
        ),
        Effect.raceFirst(Effect.andThen(Deferred.await(this.released), Effect.fail(shutDown()))),
      )
    })
  }

  private admitOrdinaryRequest(start: () => Promise<unknown>): Promise<unknown> {
    if (this.admittedRequests >= DB_WORKER_REQUEST_CAPACITY)
      return Promise.reject(new Error('too many outstanding database worker requests'))

    this.admittedRequests++
    let released = false
    const release = (): void => {
      if (released) return
      released = true
      this.admittedRequests--
    }

    let request: Promise<unknown>
    try {
      request = start()
    } catch (cause) {
      release()
      return Promise.reject(toError(cause))
    }
    request.then(release, release)
    return request
  }

  /** Repeats a read when a mutation overtook its response. */
  private stableRead(call: DbWorkerCall): Effect.Effect<unknown, unknown> {
    return Effect.gen({ self: this }, function* () {
      while (true) {
        if (this.stopping) return yield* Effect.fail(shutDown())
        let requestedRevision = 0
        const value = yield* this.send(call, () => {
          // Taken at dispatch: only later changes can make this response stale.
          requestedRevision = this.dataRevision
        })
        if (requestedRevision === this.dataRevision) return value
      }
    })
  }

  /** Has its own flight, so aborting it leaves other callers' reads intact. */
  callRead<Tag extends DbWorkerTag>(call: DbWorkerCall<Tag>, signal: AbortSignal): Promise<DbWorkerResult<Tag>> {
    if (readFlightKey(call as DbWorkerCall) === null)
      return Promise.reject(new Error('operation is not a database worker read'))
    // The transport decoded the result with the success codec of this tag.
    return this.admitOrdinaryRequest(() => this.run(this.stableRead(call as DbWorkerCall), { signal })) as Promise<
      DbWorkerResult<Tag>
    >
  }

  /** Identical pure reads share one flight. */
  call<Tag extends DbWorkerTag>(call: DbWorkerCall<Tag>): Promise<DbWorkerResult<Tag>> {
    // The transport decoded the result with the success codec of this tag.
    return this.dispatch(call as DbWorkerCall) as Promise<DbWorkerResult<Tag>>
  }

  private dispatch(call: DbWorkerCall): Promise<unknown> {
    if (call.tag === 'scan:abort') return this.run(this.scanAbortEffect())
    if (call.tag === 'worker:shutdown') return this.run(this.send(call))
    let flightCall: DbWorkerCall
    let key: string | null
    try {
      // A snapshot, so a caller mutating its payload cannot change a shared flight.
      flightCall = structuredClone(call)
      key = readFlightKey(flightCall)
    } catch {
      return this.admitOrdinaryRequest(() => this.run(this.send(call)))
    }
    if (key === null) return this.admitOrdinaryRequest(() => this.run(this.send(call)))
    const hit = this.inflightReads.get(key)
    if (hit) return hit
    const flight = this.admitOrdinaryRequest(() => this.run(this.stableRead(flightCall)))
    this.inflightReads.set(key, flight)
    const forget = (): void => {
      if (this.inflightReads.get(key) === flight) this.inflightReads.delete(key)
    }
    flight.then(forget, forget)
    return flight
  }

  /**
   * On expiry the whole worker is terminated and only then replaced; a live worker is never
   * abandoned.
   */
  scanAbortEffect(
    timeoutMs = SCAN_ABORT_DRAIN_TIMEOUT_MS,
    replacementTimeoutMs = SCAN_ABORT_DRAIN_TIMEOUT_MS,
  ): Effect.Effect<unknown, unknown> {
    return Effect.gen({ self: this }, function* () {
      const ongoing = this.recovery
      if (ongoing) return yield* Effect.as(Deferred.await(ongoing), null)
      const deadline = Duration.millis(timeoutMs)
      const started = this.abortFlight
        ? Option.some(this.abortFlight)
        : yield* this.startAbortFlight().pipe(Effect.timeoutOption(deadline))
      // No generation served the abort in time: there is nothing live to recover.
      if (Option.isNone(started)) return yield* Effect.fail(new Error('scan abort drain timed out'))
      const flight = started.value
      const response = yield* Fiber.join(flight.fiber).pipe(Effect.timeoutOption(deadline))
      if (Option.isSome(response)) return response.value
      yield* this.recoverStuckWorker(flight.generation, replacementTimeoutMs)
      return yield* Effect.fail(new Error('scan abort drain timed out; worker was restarted'))
    })
  }

  /** Concurrent aborts share one request. */
  private startAbortFlight(): Effect.Effect<AbortFlight, unknown> {
    return Effect.gen({ self: this }, function* () {
      // Goes to the generation live now, which recovery then retires.
      const generation = yield* this.withGeneration(true, 'queue', Effect.succeed)
      const fiber = yield* Effect.forkIn(generation.request(SCAN_ABORT_CALL), this.scope)
      const flight: AbortFlight = { fiber, generation }
      this.abortFlight = flight
      fiber.addObserver(() => {
        if (this.abortFlight === flight) this.abortFlight = null
      })
      return flight
    })
  }

  /**
   * Requests sent meanwhile wait for the outcome. A failed recovery stays installed, so later
   * requests fail closed.
   */
  private recoverStuckWorker(target: DbWorkerGeneration, replacementTimeoutMs: number): Effect.Effect<void, unknown> {
    return Effect.suspend(() => {
      if (this.recovery) return Deferred.await(this.recovery)
      const outcome = Deferred.makeUnsafe<undefined, unknown>()
      this.recovery = outcome
      let retired = false
      let booted = false
      const terminated = new Error('data worker terminated after scan abort timed out')
      const recover = Effect.flatMap(Deferred.await(this.supervisor), supervisor =>
        supervisor.replace({
          target,
          retire: generation =>
            Effect.suspend(() => {
              generation.retire()
              return generation.terminate.pipe(
                Effect.tapError(error => Effect.sync(() => generation.fail(error))),
                Effect.andThen(
                  Effect.sync(() => {
                    generation.fail(terminated)
                    retired = true
                  }),
                ),
              )
            }),
          proceed: Effect.sync(() => !this.stopping),
          deadline: Duration.millis(replacementTimeoutMs),
          // Set as soon as the replacement fails, because waiting requests read it.
          timedOut: () => (this.lastFailure = new Error('replacement worker did not become ready')),
          onReady: Effect.sync(() => {
            booted = true
            this.emitEvent({ event: 'scan:error', manual: true, message: 'scan abort timed out; worker restarted' })
            this.emitEvent({ event: 'scan:idle' })
          }).pipe(Effect.tapCause(cause => Effect.sync(() => (this.lastFailure = squashToError(cause))))),
        }),
      ).pipe(
        Effect.tapCause(cause =>
          Effect.sync(() => {
            this.lastFailure = squashToError(cause)
            if (retired && !booted && !this.stopping) {
              this.emitEvent({
                event: 'scan:error',
                manual: true,
                message: 'scan stopped after abort timeout; replacement worker failed to start',
              })
              this.emitEvent({ event: 'scan:idle' })
            }
          }),
        ),
      )
      return Effect.uninterruptible(
        recover.pipe(
          Effect.onExit(exit =>
            Effect.suspend(() => {
              if (Exit.isSuccess(exit) && this.recovery === outcome) this.recovery = null
              return Deferred.done(
                outcome,
                Exit.isSuccess(exit) ? Exit.succeed(undefined) : Exit.fail(squashToError(exit.cause)),
              )
            }),
          ),
        ),
      )
    })
  }

  private emitEvent(event: DbWorkerEvent): void {
    for (const listener of this.eventListeners) listener(event)
  }

  onEvent(listener: (event: DbWorkerEvent) => void): () => void {
    this.eventListeners.add(listener)
    return () => {
      this.eventListeners.delete(listener)
    }
  }

  /** Fires once a replacement owns the ledger, also after a lost write acknowledgement. */
  onReplaced(listener: () => void): () => void {
    this.replacementListeners.add(listener)
    return () => {
      this.replacementListeners.delete(listener)
    }
  }

  /**
   * A hanging or failed close request does not stop the teardown, which runs even when the caller
   * is interrupted. Idempotent.
   */
  shutdownEffect(timeoutMs = 2000): Effect.Effect<void> {
    return Effect.uninterruptibleMask(restore =>
      Effect.suspend(() => {
        if (this.teardown) return Deferred.await(this.teardown)
        const done = Deferred.makeUnsafe<undefined>()
        this.teardown = done
        this.stopping = true
        return Effect.gen({ self: this }, function* () {
          yield* Effect.exit(restore(this.send(SHUTDOWN_CALL).pipe(Effect.timeoutOption(Duration.millis(timeoutMs)))))
          yield* Deferred.succeed(this.released, undefined)
          yield* Fiber.interrupt(this.boot)
          yield* Effect.exit(Scope.close(this.scope, Exit.void))
        }).pipe(Effect.ensuring(Deferred.succeed(done, undefined)))
      }),
    )
  }

  /**
   * The worker checkpoints and closes the ledger first, within the deadline. Quitting must never
   * block on this.
   */
  shutdown(timeoutMs = 2000): Promise<void> {
    return this.run(this.shutdownEffect(timeoutMs))
  }

  /** For tests; the app uses `shutdown()`. */
  terminate(): Promise<void> {
    return this.shutdown(0)
  }
}
