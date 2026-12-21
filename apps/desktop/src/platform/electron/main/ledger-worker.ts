import { WorkerRpcError } from '@watchtower/shared/rpc/worker'
import {
  type LedgerCarryOverOutcome,
  type LedgerOnlyData,
  type LedgerRebuildResult,
  type LedgerStatus,
  LedgerUnavailable,
} from '@watchtower/shared/schemas/ledger-status'
import * as Cause from 'effect/Cause'
import * as Clock from 'effect/Clock'
import * as Context from 'effect/Context'
import * as Effect from 'effect/Effect'
import * as Exit from 'effect/Exit'
import * as FileSystem from 'effect/FileSystem'
import * as Layer from 'effect/Layer'
import * as Option from 'effect/Option'
import * as Ref from 'effect/Ref'
import * as Schedule from 'effect/Schedule'
import * as Schema from 'effect/Schema'
import * as Scope from 'effect/Scope'
import * as Semaphore from 'effect/Semaphore'
import * as Stream from 'effect/Stream'
import * as SubscriptionRef from 'effect/SubscriptionRef'

import { type LedgerCarryOver, readLedgerCarryOver } from '@/platform/electron/main/ledger-carry-over.js'
import { LifecycleEvents } from '@/platform/electron/main/lifecycle-events.js'
import type { DbWorkerClient } from '@/platform/electron/workers/client.js'
import { DbWorkerRequestError, type DbWorkerRpc, makeDbWorkerRpc } from '@/platform/electron/workers/db-worker.js'

/** The part of `DbWorkerClient` the ledger owner drives; tests pass a fake. */
export type LedgerWorkerClient = Pick<DbWorkerClient, 'ready' | 'rpc' | 'call' | 'callRead' | 'shutdownEffect'>

/**
 * The stable handle the rest of main holds on the ledger. It outlives the worker behind it: a rebuild replaces the
 * worker, and every call goes to the current one. While the ledger is damaged or being rebuilt, calls fail with
 * `LedgerUnavailable` (inside `DbWorkerRequestError` for `rpc`).
 */
export interface LedgerClient {
  readonly rpc: DbWorkerRpc
  readonly call: DbWorkerClient['call']
  readonly callRead: DbWorkerClient['callRead']
}

/** A rebuild could not run or did not finish. The ledger stays damaged. */
export class LedgerRebuildError extends Schema.TaggedError<LedgerRebuildError>()('LedgerRebuildError', {
  code: Schema.Literals(['not-damaged', 'unavailable', 'move-failed', 'restart-failed']),
  cause: Schema.optional(Schema.Defect()),
}) {
  override get message(): string {
    return `The ledger rebuild failed: ${this.code}.`
  }
}

/** The recovery hint of the one log record a damaged ledger writes. */
export const DAMAGED_LEDGER_LOG_HINT =
  'rebuild it from Analytics, or move the file and its -wal and -shm files aside, or restore a backup'

/** Internal phase: the renderer's status, plus a boot failure that is not a damaged file (the app quits on it). */
type LedgerPhase = LedgerStatus | { readonly _tag: 'failed'; readonly error: unknown }

interface Generation {
  readonly client: LedgerWorkerClient
  readonly scope: Scope.Closeable
}

export interface LedgerWorkerOptions<R> {
  /** Absolute path of `ledger.db`. */
  readonly filename: string
  /** Acquires a worker client in the current scope (`DbWorkerClient.make`). Called again by a rebuild. */
  readonly spawn: Effect.Effect<LedgerWorkerClient, never, R>
  /** Reads the ledger-only data from a damaged file; defaults to a read-only SQLite read. */
  readonly readCarryOver?: (filename: string) => Effect.Effect<LedgerCarryOver>
}

/** A worker request the ledger refused because it is damaged or being rebuilt. */
export const ledgerUnavailableCause = (error: unknown): LedgerUnavailable | undefined =>
  error instanceof DbWorkerRequestError && error.cause instanceof LedgerUnavailable ? error.cause : undefined

/** The worker's ready handshake reported a damaged ledger file (`DamagedDatabase` in the worker). */
const isDamagedBoot = (error: unknown): boolean => error instanceof WorkerRpcError && error.code === 'database-damaged'

/** A terminated worker's file handles can take a moment to close on Windows. */
const MOVE_RETRY = { schedule: Schedule.spaced('200 millis'), times: 10 } as const

/** `20261214T091300Z`: sortable and valid in a file name on every platform. */
const backupStamp = (millis: number): string =>
  new Date(millis)
    .toISOString()
    .replace(/[-:]/g, '')
    .replace(/\.\d+Z$/, 'Z')

const SIDECARS = ['-wal', '-shm'] as const

/**
 * The main isolate's handle on the db-worker (the ledger's owner, ADR 0023). The layer is inert: the worker is spawned
 * by `start`, once the composition root is ready for it, so a second instance that quits at once never spawns a second
 * ledger owner. Each worker client lives in its own child of the layer's scope: `shutdown` in the quit sequence or the
 * scope's closing shuts it down, and a rebuild replaces it.
 *
 * A damaged ledger file does not stop the app: the status becomes `damaged`, one log record names the file, ledger
 * calls fail with `LedgerUnavailable`, and `rebuild` moves the file aside and opens a new ledger.
 */
export class LedgerWorker extends Context.Service<
  LedgerWorker,
  {
    /** Absolute path of `ledger.db`. */
    readonly filename: string
    /** Spawns the worker on the first call; every later call returns the same client. */
    readonly start: Effect.Effect<LedgerClient>
    /** The client once started. */
    readonly current: Effect.Effect<Option.Option<LedgerClient>>
    /** For callbacks that run outside Effect (tray menu actions). */
    readonly currentUnsafe: () => LedgerClient | undefined
    /** The ledger's state now. */
    readonly status: Effect.Effect<LedgerStatus>
    /** The current state, then every change. */
    readonly statusChanges: Stream.Stream<LedgerStatus>
    /**
     * Waits until the first worker answered its ready handshake. Fails with `LedgerUnavailable` when the ledger is
     * damaged or being rebuilt, and with the boot failure when the worker could not start for another reason.
     */
    readonly awaitReady: Effect.Effect<void, unknown>
    /**
     * Moves the damaged file (and its -wal and -shm files) aside as `ledger.db.damaged-<timestamp>`, opens a new
     * ledger, carries over the ledger-only data it can still read, then starts a full scan.
     */
    readonly rebuild: Effect.Effect<LedgerRebuildResult, LedgerRebuildError>
    /** Graceful close; a no-op before `start` and after the first call. */
    readonly shutdown: Effect.Effect<void>
  }
>()('watchtower/main/LedgerWorker') {
  static readonly layer = <R>(
    options: LedgerWorkerOptions<R>,
  ): Layer.Layer<LedgerWorker, never, Exclude<R, Scope.Scope> | FileSystem.FileSystem | LifecycleEvents> =>
    Layer.effect(
      LedgerWorker,
      Effect.gen(function* () {
        const { filename } = options
        const readCarryOver = options.readCarryOver ?? readLedgerCarryOver
        const scope = yield* Effect.scope
        const context = yield* Effect.context<Exclude<R, Scope.Scope>>()
        const fs = yield* FileSystem.FileSystem
        const lifecycle = yield* LifecycleEvents
        const phase = yield* SubscriptionRef.make<LedgerPhase>({ _tag: 'opening' })
        const active = yield* Ref.make(Option.none<Generation>())
        const started = yield* Ref.make(false)
        const stopped = yield* Ref.make(false)
        const lock = yield* Semaphore.make(1)

        const visible = (current: LedgerPhase): LedgerStatus =>
          current._tag === 'failed' ? { _tag: 'opening' } : current

        /** Routes one call to the current worker, or refuses it while the ledger is unavailable. */
        const route = <A>(run: (client: LedgerWorkerClient) => Promise<A>): Promise<A> => {
          const current = SubscriptionRef.getUnsafe(phase)
          if (current._tag === 'damaged' || current._tag === 'rebuilding')
            return Promise.reject(LedgerUnavailable.of(current._tag))
          const generation = Option.getOrUndefined(Ref.getUnsafe(active))
          if (!generation) return Promise.reject(LedgerUnavailable.of('rebuilding'))
          // A call queued while the worker booted fails with the boot error when the file turns out to be damaged.
          return run(generation.client).catch((error: unknown) =>
            Promise.reject(isDamagedBoot(error) ? LedgerUnavailable.of('damaged') : error),
          )
        }
        const client: LedgerClient = {
          rpc: makeDbWorkerRpc(call => route(worker => worker.call(call))),
          call: call => route(worker => worker.call(call)),
          callRead: (call, signal) => route(worker => worker.callRead(call, signal)),
        }

        const spawnGeneration = Effect.gen(function* () {
          const child = yield* Scope.fork(scope)
          const worker = yield* options.spawn.pipe(Scope.provide(child), Effect.provide(context))
          yield* Ref.set(active, Option.some({ client: worker, scope: child }))
          return worker
        })

        const retireGeneration = Effect.gen(function* () {
          const generation = yield* Ref.getAndSet(active, Option.none())
          if (Option.isNone(generation)) return
          yield* generation.value.client.shutdownEffect()
          yield* Scope.close(generation.value.scope, Exit.void)
        })

        const opened = (worker: LedgerWorkerClient) =>
          Effect.exit(Effect.tryPromise({ try: () => worker.ready, catch: error => error }))

        const reportDamaged = Effect.logError('ledger.open damaged').pipe(
          Effect.annotateLogs({
            event: 'ledger.open',
            outcome: 'failed',
            code: 'database-damaged',
            file: filename,
            label: DAMAGED_LEDGER_LOG_HINT,
          }),
        )

        /** Settles the first worker's handshake into the phase. */
        const settleFirstOpen = (worker: LedgerWorkerClient) =>
          Effect.gen(function* () {
            const exit = yield* opened(worker)
            const current = yield* Ref.get(active)
            if (Option.isNone(current) || current.value.client !== worker) return
            if (Exit.isSuccess(exit)) return yield* SubscriptionRef.set(phase, { _tag: 'ready' })
            const found = Cause.findError(exit.cause)
            const failure = found._tag === 'Success' ? found.success : Cause.squash(exit.cause)
            if (isDamagedBoot(failure)) {
              yield* SubscriptionRef.set(phase, { _tag: 'damaged', filename, reason: 'corrupt' })
              return yield* reportDamaged
            }
            yield* SubscriptionRef.set(phase, { _tag: 'failed', error: failure })
          })

        const start = lock.withPermit(
          Effect.gen(function* () {
            if (yield* Ref.getAndSet(started, true)) return client
            const worker = yield* spawnGeneration
            yield* Effect.forkIn(settleFirstOpen(worker), scope)
            return client
          }),
        )

        const awaitReady = SubscriptionRef.changes(phase).pipe(
          Stream.filter(current => current._tag !== 'opening'),
          Stream.runHead,
          Effect.flatMap(next => {
            if (Option.isNone(next)) return Effect.fail(LedgerUnavailable.of('damaged'))
            const current = next.value
            switch (current._tag) {
              case 'ready':
                return Effect.void
              case 'failed':
                return Effect.fail(current.error)
              default:
                return Effect.fail(LedgerUnavailable.of(current._tag === 'rebuilding' ? 'rebuilding' : 'damaged'))
            }
          }),
        )

        /** Moves the file and its sidecars aside; on a failure, puts back what moved so the pair stays together. */
        const moveAside = (backup: string) =>
          Effect.gen(function* () {
            const moved: Array<readonly [string, string]> = []
            const move = (from: string, to: string) =>
              fs.rename(from, to).pipe(
                Effect.retry(MOVE_RETRY),
                Effect.tap(() => Effect.sync(() => moved.push([from, to]))),
              )
            yield* Effect.gen(function* () {
              yield* move(filename, backup)
              for (const suffix of SIDECARS) {
                if (yield* fs.exists(filename + suffix)) yield* move(filename + suffix, backup + suffix)
              }
            }).pipe(
              Effect.tapError(() =>
                Effect.forEach([...moved].reverse(), ([from, to]) => Effect.ignore(fs.rename(to, from)), {
                  discard: true,
                }),
              ),
              Effect.mapError(cause => new LedgerRebuildError({ code: 'move-failed', cause })),
            )
          })

        const carry = <A>(
          data: LedgerOnlyData,
          values: ReadonlyArray<A> | undefined,
          write: (value: A) => Effect.Effect<unknown, unknown>,
        ): Effect.Effect<{ data: LedgerOnlyData; outcome: LedgerCarryOverOutcome }> => {
          if (values === undefined) return Effect.succeed({ data, outcome: 'unreadable' })
          if (values.length === 0) return Effect.succeed({ data, outcome: 'empty' })
          return Effect.forEach(values, write, { discard: true }).pipe(
            Effect.map((): LedgerCarryOverOutcome => 'carried'),
            Effect.orElseSucceed((): LedgerCarryOverOutcome => 'failed'),
            Effect.map(outcome => ({ data, outcome })),
          )
        }
        const single = <A>(value: A | null | undefined): ReadonlyArray<A> | undefined =>
          value === undefined ? undefined : value === null ? [] : [value]

        const carryOver = (rpc: DbWorkerRpc, read: LedgerCarryOver) =>
          Effect.all([
            carry('model-aliases', read.modelAliases, alias => rpc['models:addAlias'](alias)),
            carry('price-overrides', read.priceOverrides, price => rpc['models:setPrice'](price)),
            carry('display-currency', single(read.displayCurrency), code => rpc['currency:set']({ code })),
            carry('refresh-cadence', single(read.refreshCadence), value => rpc['cadence:set']({ value })),
            carry('skill-dismissals', read.skillDismissals, dismissal => rpc['skills:dismiss'](dismissal)),
            carry('ledger-mcp-startup', single(read.ledgerMcpStartup), mode => rpc['ledger-mcp:startup:set']({ mode })),
          ])

        const rebuildSteps = Effect.gen(function* () {
          yield* retireGeneration
          const backup = `${filename}.damaged-${backupStamp(yield* Clock.currentTimeMillis)}`
          yield* moveAside(backup)
          const read = yield* readCarryOver(backup)
          const worker = yield* spawnGeneration
          const exit = yield* opened(worker)
          if (Exit.isFailure(exit)) {
            yield* retireGeneration
            return yield* new LedgerRebuildError({ code: 'restart-failed', cause: exit.cause })
          }
          const carried = yield* carryOver(worker.rpc, read)
          yield* SubscriptionRef.set(phase, { _tag: 'ready' })
          // Every window snapshots again and reloads its ledger reads, as after a worker crash.
          yield* lifecycle.publish({ _tag: 'WorkerReplaced' })
          yield* Effect.logInfo('ledger.rebuild done').pipe(
            Effect.annotateLogs({ event: 'ledger.rebuild', outcome: 'success', file: backup }),
          )
          // The new ledger is empty: a full scan brings the usage history back from the session files.
          yield* Effect.forkIn(Effect.ignore(worker.rpc['scan:start']({})), scope)
          return { backupFilename: backup, carryOver: carried }
        })

        const rebuild = lock.withPermit(
          Effect.gen(function* () {
            if (yield* Ref.get(stopped)) return yield* new LedgerRebuildError({ code: 'unavailable' })
            const current = yield* SubscriptionRef.get(phase)
            if (current._tag !== 'damaged') return yield* new LedgerRebuildError({ code: 'not-damaged' })
            yield* SubscriptionRef.set(phase, { _tag: 'rebuilding', filename })
            return yield* rebuildSteps.pipe(
              Effect.tapError(error =>
                Effect.andThen(
                  SubscriptionRef.set(phase, {
                    _tag: 'damaged',
                    filename,
                    // The file was not moved: it is still the damaged original.
                    reason: error.code === 'move-failed' ? current.reason : 'rebuild-failed',
                  }),
                  Effect.logError('ledger.rebuild failed').pipe(
                    Effect.annotateLogs({ event: 'ledger.rebuild', outcome: 'failed', code: error.code }),
                  ),
                ),
              ),
            )
          }),
        )

        // Not behind the lock: quitting never waits for a rebuild. A worker a rebuild spawns afterwards closes with the
        // layer's scope.
        const shutdown = yield* Effect.cached(
          Effect.gen(function* () {
            yield* Ref.set(stopped, true)
            const generation = yield* Ref.get(active)
            if (Option.isSome(generation)) yield* generation.value.client.shutdownEffect()
          }),
        )

        return LedgerWorker.of({
          filename,
          start,
          current: Effect.map(Ref.get(started), isStarted => (isStarted ? Option.some(client) : Option.none())),
          currentUnsafe: () => (Ref.getUnsafe(started) ? client : undefined),
          status: Effect.map(SubscriptionRef.get(phase), visible),
          statusChanges: SubscriptionRef.changes(phase).pipe(Stream.map(visible), Stream.changesWith(sameStatus)),
          awaitReady,
          rebuild,
          shutdown,
        })
      }),
    )
}

function sameStatus(left: LedgerStatus, right: LedgerStatus): boolean {
  return (
    left._tag === right._tag &&
    (left._tag !== 'damaged' ||
      (right._tag === 'damaged' && left.reason === right.reason && left.filename === right.filename))
  )
}
