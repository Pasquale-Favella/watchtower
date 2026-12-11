import { Worker } from 'node:worker_threads'

import * as Cause from 'effect/Cause'
import * as Context from 'effect/Context'
import * as Deferred from 'effect/Deferred'
import * as Duration from 'effect/Duration'
import * as Effect from 'effect/Effect'
import * as Exit from 'effect/Exit'
import * as Fiber from 'effect/Fiber'
import * as Option from 'effect/Option'
import * as Scope from 'effect/Scope'

import { WORKER_REQUEST_CAPACITY } from '@/shared/rpc/worker.js'
import { type DbWorkerRpc, makeDbWorkerRpc } from '@/platform/electron/workers/db-worker.js'
import type { DbWorkerData, DbWorkerEvent } from '@/platform/electron/workers/protocol.js'
import {
  type DbWorkerCall,
  type DbWorkerResult,
  type DbWorkerTag,
  readFlightKey,
  sendWorkerCall,
} from '@/platform/electron/workers/rpc-operations.js'
import { openWorkerRpcTransport } from '@/platform/electron/workers/rpc-transport.js'
import {
  type SupervisedGeneration,
  type SupervisedRpcWorker as SupervisedRpcWorkerHandle,
  SupervisedRpcWorker,
} from '@/platform/electron/workers/supervised-rpc-worker.js'

/**
 * Main-side handle to the db-worker thread (ADR 0023). `rpc` exposes one typed
 * method per worker operation; `call` is its Promise form, and `callRead` is a
 * cancellable read for the ledger MCP query adapter. Every form is one typed
 * `DbWorkerCall` before any supervision applies; typed failures retain their
 * safe codes. Ordered worker events arrive on `onEvent` before related replies
 * settle.
 *
 * Each worker incarnation is one generation of a `SupervisedRpcWorker`, which
 * owns the respawn backoff, admission to the transport and the forced
 * replacement behind scan-abort recovery. The client lives in a scope:
 * `DbWorkerClient.make` ties it to its owner's scope (the `LedgerWorker`
 * service), whose closing shuts it down.
 *
 * Robustness policy:
 * - Boot handshake: `ready` resolves once the worker owns the ledger. A boot
 *   failure (e.g. an unopenable DB) rejects it and is NEVER
 *   respawned — respawning a worker that cannot init is a hot loop.
 * - Crash policy: a worker that exits AFTER becoming ready is recreated
 *   (fresh ledger connection — WAL-safe) after the capped, jittered backoff
 *   while in-flight requests reject. Requests sent before the replacement is
 *   ready wait for it (under admission); they fail if the respawn gives up or
 *   the client shuts down. No silent replay: writes must never run twice.
 * - Read coalescing: an identical pure-read tag+payload already in flight
 *   shares one execution (double-mounts, tick+mount races). Writes always execute.
 */
/** The sliver of `node:worker_threads.Worker` the client drives — structural
 * so tests can inject a fake port instead of spawning a real thread. */
export interface DbWorkerPort {
  postMessage(message: unknown): void
  on(event: string, listener: (...args: unknown[]) => void): unknown
  terminate(): Promise<unknown>
}

export type DbWorkerFactory = (scriptPath: string, workerData: DbWorkerData) => DbWorkerPort

/** The typed transport of one open generation. */
export interface DbWorkerTransport {
  /** Send one typed call; the result was decoded with the success codec of its tag. */
  readonly request: (call: DbWorkerCall) => Effect.Effect<unknown, unknown>
}

export interface DbWorkerTransportCallbacks {
  readonly onEvent: (event: DbWorkerEvent) => void
  readonly onFailure: (error: Error) => void
}

/** Opens the typed transport over one native worker inside the generation
 * scope and succeeds once the worker owns the ledger. Closing the scope closes
 * the transport; the native worker stays the client's to terminate. */
export type DbWorkerTransportFactory = (
  worker: DbWorkerPort,
  callbacks: DbWorkerTransportCallbacks,
) => Effect.Effect<DbWorkerTransport, Error, Scope.Scope>

export interface DbWorkerClientOptions {
  /** Services the client's fibers run with (the Clock in tests); empty by default. */
  readonly services?: Context.Context<never>
  /** The attempt-N crash-respawn delay; defaults to the capped, jittered exponential. */
  readonly respawnDelay?: (attempt: number) => Effect.Effect<Duration.Duration>
}

const toError = (cause: unknown): Error => (cause instanceof Error ? cause : new Error(String(cause)))

const squashToError = (cause: Cause.Cause<unknown>): Error => toError(Cause.squash(cause))

const defaultFactory: DbWorkerFactory = (scriptPath, workerData) => {
  const worker = new Worker(scriptPath, { workerData })
  const terminate = worker.terminate.bind(worker)
  let termination: Promise<number> | undefined
  // Both the supervisor deadline and the official adapter finalizer reach this
  // same native termination, including after a protocol failure.
  worker.terminate = () => (termination ??= terminate())
  return worker
}

const defaultTransportFactory: DbWorkerTransportFactory = (worker, callbacks) =>
  Effect.gen(function* () {
    if (!(worker instanceof Worker))
      return yield* Effect.fail(new Error('The worker RPC transport requires a native Worker.'))
    const transport = yield* Effect.acquireRelease(
      Effect.tryPromise({
        try: () =>
          openWorkerRpcTransport(worker, {
            onEvent: event => {
              if (event.event !== 'worker:events-ready') callbacks.onEvent(event)
            },
            onFailure: callbacks.onFailure,
          }),
        catch: toError,
      }),
      handle => Effect.promise(() => handle.close()),
    )
    yield* Effect.tryPromise({ try: () => transport.ready, catch: toError })
    return { request: call => sendWorkerCall(transport.client, call) } satisfies DbWorkerTransport
  })

/** Crash-respawn backoff policy, shared with every supervised worker. */
export {
  RESPAWN_BACKOFF_BASE_MS,
  RESPAWN_BACKOFF_CAP_MS,
  RESPAWN_BACKOFF_RESET_AFTER_MS,
  nextRespawnAttempt,
  respawnBackoffDelayForAttempt,
  respawnBackoffSchedule,
} from '@/platform/electron/workers/supervised-rpc-worker.js'

/** A scan abort normally waits for the worker's real parser/callback drain.
 * If that never arrives, kill the owning thread under the same bound as
 * graceful shutdown; only then may its replacement receive requests. */
export const SCAN_ABORT_DRAIN_TIMEOUT_MS = 2_000
/** Bounds distinct ordinary logical requests, including requests awaiting recovery. */
export const DB_WORKER_REQUEST_CAPACITY = WORKER_REQUEST_CAPACITY
/** Transport slots beyond ordinary requests for the cooperative abort and the
 * graceful shutdown, so neither waits behind a full request window. */
const CONTROL_REQUEST_SLOTS = 2
/** Bounds the supervisor's drain once every caller was released by shutdown. */
const SUPERVISOR_DRAIN_TIMEOUT_MS = 2_000

const SHUTDOWN_CALL: DbWorkerCall<'worker:shutdown'> = { tag: 'worker:shutdown', payload: undefined }
const SCAN_ABORT_CALL: DbWorkerCall<'scan:abort'> = { tag: 'scan:abort', payload: undefined }

const shutDown = (): Error => new Error('data worker shut down')

/** The supervisor's refusal of a call (no generation can serve it). The
 * client reports the failure that made the worker unavailable instead. */
class DbWorkerUnavailable {
  readonly _tag = 'DbWorkerUnavailable'
}

/** One worker incarnation, as the supervisor's client. */
interface DbWorkerGeneration {
  /** Send one call; it loses to this generation's failure. */
  readonly request: (call: DbWorkerCall) => Effect.Effect<unknown, unknown>
  /** Native termination, started once and shared by every caller. */
  readonly terminate: Effect.Effect<void, Error>
  /** Ignore this generation's events from now on (forced retirement started). */
  readonly retire: () => void
  /** Fail this generation; the first failure wins and in-flight requests fail with it. */
  readonly fail: (error: Error) => void
}

/** One shared cooperative abort request and the generation it was sent to. */
interface AbortFlight {
  readonly fiber: Fiber.Fiber<unknown, unknown>
  readonly generation: DbWorkerGeneration
}

type DbWorkerSupervisor = SupervisedRpcWorkerHandle<DbWorkerGeneration, never, DbWorkerUnavailable, Error>

export class DbWorkerClient {
  private readonly run: <A, E>(effect: Effect.Effect<A, E>, options?: Effect.RunOptions) => Promise<A>
  /** Owns the supervisor and every generation; closed by shutdown. */
  private readonly scope: Scope.Closeable = Scope.makeUnsafe()
  private readonly supervisor = Deferred.makeUnsafe<DbWorkerSupervisor, Error>()
  /** Completes when shutdown releases every caller still waiting on the worker. */
  private readonly released = Deferred.makeUnsafe<undefined>()
  private readonly boot: Fiber.Fiber<unknown, unknown>
  private stopping = false
  private teardown: Deferred.Deferred<undefined> | null = null
  private inflightReads = new Map<string, Promise<unknown>>()
  private admittedRequests = 0
  private abortFlight: AbortFlight | null = null
  /** The scan-abort recovery in progress, or the failed one that keeps the client closed. */
  private recovery: Deferred.Deferred<undefined, unknown> | null = null
  /** The failure that made the worker unavailable, reported to refused calls. */
  private lastFailure: Error | null = null
  /** Advances when a broadcast means an in-flight read may have gone stale. */
  private dataRevision = 0
  private eventListeners = new Set<(event: DbWorkerEvent) => void>()
  private replacementListeners = new Set<() => void>()
  /** Resolves when the worker owns the ledger; rejects on boot failure. */
  readonly ready: Promise<void>
  /** Typed operations of the worker group, supervised by this client. */
  readonly rpc: DbWorkerRpc = makeDbWorkerRpc(call => this.dispatch(call))

  /** A client that owns its own lifetime until `shutdown`; `DbWorkerClient.make`
   * ties it to a scope instead. */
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
    // The constructor never awaits `ready` itself — mark it handled so a
    // boot failure the app surfaces elsewhere is not ALSO an unhandled
    // rejection. External `await client.ready` still observes the outcome.
    this.ready.catch(() => {})
  }

  /** A client owned by the current scope: closing the scope shuts it down. Its
   * fibers (respawn backoff, recovery) run with the caller's services. */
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

  /** One generation: the native thread, its transport and the ready handshake.
   * The scope's finalizers close the transport, then terminate the thread. */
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
              : // Never lived (bad DB path, corrupt store, …): the boot error.
                `data worker failed to start (exit ${String(raw)})`,
          ),
        )
      })
      let termination: Promise<void> | undefined
      // Worker.terminate() resolves only after the isolate has exited, which
      // is the hard no-more-writes boundary.
      const terminate = Effect.tryPromise({
        try: () =>
          (termination ??= Promise.resolve()
            .then(() => worker.terminate())
            .then(() => undefined)),
        catch: toError,
      })
      // Runs after the transport closed: a worker that already exited (graceful close) is not terminated.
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
    if (event.event === 'store:changed' || event.event === 'config:changed' || event.event === 'ledger:reset')
      this.dataRevision++
    this.emitEvent(event)
  }

  private notifyReplaced(): void {
    if (this.stopping) return
    this.dataRevision++
    for (const listener of this.replacementListeners) listener()
  }

  /** Send one call through the supervisor. A refusal reports the failure that
   * made the worker unavailable; shutdown releases every waiting caller. */
  private send(call: DbWorkerCall, beforeDispatch?: () => void): Effect.Effect<unknown, unknown> {
    const control = call.tag === 'worker:shutdown'
    // Graceful shutdown never waits for a respawn: a crashed worker has nothing to close.
    return this.withGeneration(control, control ? 'refuse' : 'queue', generation => {
      beforeDispatch?.()
      return generation.request(call)
    })
  }

  /** Run `use` on the live generation through the supervisor; after a crash
   * it waits for the respawned generation unless `whileRespawning` refuses.
   * Only a control operation (graceful shutdown, abort) may still run once
   * shutdown began. */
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

  /** Repeat a read if a mutation broadcast overtook its worker response. */
  private stableRead(call: DbWorkerCall): Effect.Effect<unknown, unknown> {
    return Effect.gen({ self: this }, function* () {
      while (true) {
        if (this.stopping) return yield* Effect.fail(shutDown())
        let requestedRevision = 0
        const value = yield* this.send(call, () => {
          // Recovery may replace the ledger owner before this read is dispatched.
          // Only changes after dispatch can make its response stale.
          requestedRevision = this.dataRevision
        })
        if (requestedRevision === this.dataRevision) return value
      }
    })
  }

  /** A cancellable read has its own flight, so aborting it leaves other callers' reads intact. */
  callRead<Tag extends DbWorkerTag>(call: DbWorkerCall<Tag>, signal: AbortSignal): Promise<DbWorkerResult<Tag>> {
    if (readFlightKey(call as DbWorkerCall) === null)
      return Promise.reject(new Error('operation is not a database worker read'))
    // The transport decoded the result with the success codec of this tag.
    return this.admitOrdinaryRequest(() => this.run(this.stableRead(call as DbWorkerCall), { signal })) as Promise<
      DbWorkerResult<Tag>
    >
  }

  /** Invoke one typed worker operation. Identical pure reads (same tag and
   * payload) share one flight; if a mutation overtakes its response, that
   * flight re-reads before resolving. */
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

  /** Await the worker's cooperative abort. A deadline never abandons a live
   * worker in place: expiry tears down that worker's entire isolate, waits for
   * actual termination, and only then admits the replacement. Production
   * enters it through a `scan:abort` call; the Effect form keeps both
   * deadlines on the caller's Clock. */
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
      // No generation served the abort in time (a respawn still booting): nothing live to recover.
      if (Option.isNone(started)) return yield* Effect.fail(new Error('scan abort drain timed out'))
      const flight = started.value
      const response = yield* Fiber.join(flight.fiber).pipe(Effect.timeoutOption(deadline))
      if (Option.isSome(response)) return response.value
      yield* this.recoverStuckWorker(flight.generation, replacementTimeoutMs)
      return yield* Effect.fail(new Error('scan abort drain timed out; worker was restarted'))
    })
  }

  /** Concurrent aborts share one cooperative abort request. */
  private startAbortFlight(): Effect.Effect<AbortFlight, unknown> {
    return Effect.gen({ self: this }, function* () {
      // The abort goes to the generation live now, which recovery then retires.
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

  /** Terminate the stuck worker and boot its replacement through the
   * supervisor; requests sent meanwhile wait for the outcome. A failed
   * recovery stays installed, so later requests fail closed. */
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
          // Requests waiting on the replacement read `lastFailure` as soon as it fails.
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

  /** Fires once a replacement owns the ledger, including recovery after a lost write acknowledgement. */
  onReplaced(listener: () => void): () => void {
    this.replacementListeners.add(listener)
    return () => {
      this.replacementListeners.delete(listener)
    }
  }

  /**
   * Graceful shutdown (ADR 0032): the worker's close request is awaited under
   * an Effect Clock deadline (a hanging ack, an expired deadline and a failed
   * send all continue), then every waiting caller is released and the
   * supervisor scope closes, which interrupts a pending respawn backoff and
   * terminates the thread exactly once. Idempotent: a second call awaits the
   * first. The teardown runs even when the caller is interrupted.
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
   * Best-effort graceful shutdown: asks the worker to checkpoint and close
   * the ledger, then terminates the thread. Resolves once the thread is gone
   * (or the Clock deadline elapses first). Idempotent. The app's quit path calls
   * this fire-and-forget — quitting must never block on it.
   */
  shutdown(timeoutMs = 2000): Promise<void> {
    return this.run(this.shutdownEffect(timeoutMs))
  }

  /** Permanently shut the worker down (tests). The app itself uses
   * `shutdown()` from its quit path instead. */
  terminate(): Promise<void> {
    return this.shutdown(0)
  }
}
