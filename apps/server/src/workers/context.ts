import { clearLedger } from '@watchtower/core/application/commands/clear-ledger'
import { queryActiveCurrency, selectDisplayCurrency } from '@watchtower/core/application/commands/currency-commands'
import { setRefreshCadence } from '@watchtower/core/application/commands/ledger-config-commands'
import { scanLedger } from '@watchtower/core/application/commands/scan-ledger'
import { resolveCadenceMs } from '@watchtower/core/domain/sessions/cadence'
import { abortedScanError, hasScanAbortCause } from '@watchtower/core/ingestion/reconciliation/scan-control'
import { LedgerConfig, LedgerQueries } from '@watchtower/core/ports/repository'
import type { AppConfig } from '@watchtower/infrastructure/config/app-config'
import { settingsInfoEffect } from '@watchtower/infrastructure/filesystem/settings-info'
import type { HttpFetch } from '@watchtower/infrastructure/ingestion/fetch-utils'
import { fileErrorCode, takeQueuedLogRecords } from '@watchtower/infrastructure/ingestion/file-errors'
import {
  buildScanSummaryRecords,
  ScanAbortedError,
  type ScanMetadata,
  type ScanProgress,
} from '@watchtower/infrastructure/ingestion/scan'
import { logCodeFor } from '@watchtower/infrastructure/logging/operational-log'
import {
  type CurrencyOption,
  FxRates,
  isValidCurrencyCode,
  listCurrencies,
  refreshFxRateWithRates,
} from '@watchtower/infrastructure/pricing/fx'
import { refreshPricingNowEffect } from '@watchtower/infrastructure/pricing/models'
import type { EngineRuntime, EngineServices } from '@watchtower/infrastructure/runtime/engine-runtime'
import {
  type WorkerConfigRpcs,
  type WorkerCurrencyRpcs,
  type WorkerLifecycleRpcs,
  type WorkerQueryRpcs,
  type WorkerRpcGroup,
  type WorkerScanRpcs,
  type WorkerSettingsRpcs,
} from '@watchtower/shared/rpc/worker'
import * as Cause from 'effect/Cause'
import * as Effect from 'effect/Effect'
import * as Exit from 'effect/Exit'
import * as Fiber from 'effect/Fiber'
import * as FiberHandle from 'effect/FiberHandle'
import * as Schedule from 'effect/Schedule'
import type { SchemaError } from 'effect/Schema'
import * as Scope from 'effect/Scope'
import type { SqlError } from 'effect/sql/SqlError'

import { ledgerConfigRequest, type LedgerConfigTag } from './config-dispatch.js'
import type { DbWorkerData, DbWorkerEvent } from './protocol.js'
import { ledgerQueryRequest, type LedgerQueryTag } from './query-dispatch.js'
import { DbWorkerShuttingDownError } from './rpc-errors.js'
import {
  type DbWorkerCall,
  type DbWorkerPayload,
  legacyWorkerPayload,
  type OperationHandlers,
} from './rpc-operations.js'

export type DbWorkerEmit = (event: DbWorkerEvent) => void

const SCAN_FAILURE_MESSAGE = 'The scan failed.'
const SCAN_ABORTED_MESSAGE = 'scan aborted'
const PRICING_REFRESH_FAILURE_MESSAGE = 'Pricing refresh failed.'

export interface DbWorkerDeps {
  readonly runtime: EngineRuntime
  readonly readSettingsInfo?: (dataDir: string, cacheDir: string) => Effect.Effect<unknown, unknown, AppConfig>
}

/** Set when the scan is admitted, cleared when its fiber has finished. */
interface ActiveScan {
  readonly manual: boolean
  /** An abort arrived before the scan fiber was forked. */
  abortRequested: boolean
}

type ManualScanResult = { ok: boolean; aborted?: boolean; error?: string }

/** Interruption and a cooperative ScanAbortedError both read as an abort. */
function isScanAbortCause(cause: Cause.Cause<unknown>): boolean {
  return Cause.hasInterrupts(cause) || hasScanAbortCause(cause)
}

function manualScanResult(exit: Exit.Exit<unknown, unknown>): ManualScanResult {
  if (Exit.isSuccess(exit)) return { ok: true }
  const aborted = isScanAbortCause(exit.cause)
  return { ok: false, aborted, error: aborted ? SCAN_ABORTED_MESSAGE : SCAN_FAILURE_MESSAGE }
}

type ScanRequirements = ReturnType<typeof scanLedger> extends Effect.Effect<unknown, unknown, infer R> ? R : never

/** Scans and heavy aggregations run here so they block this thread, never the main event loop. */
export class DbWorkerContext {
  private runtime: EngineRuntime
  private dataDir: string
  private cacheDir: string
  private emit: DbWorkerEmit
  private readSettingsInfo: NonNullable<DbWorkerDeps['readSettingsInfo']>
  /** In memory only: the last scan completed since the worker started. */
  private lastScanMetadata: ScanMetadata | null = null
  /** Stays set until the scan fiber has finished, finalizers included. */
  private activeScan: ActiveScan | null = null
  private cadenceFiber: Fiber.Fiber<unknown, never> | null = null
  private cadenceGeneration = 0
  /** Emitted before the write is acknowledged, so a read already in flight is repeated. */
  private readonly configChanged = Effect.sync(() => this.emit({ event: 'config:changed' }))
  private readonly backgroundScope = Scope.makeUnsafe()
  private readonly scanScope = Scope.makeUnsafe()
  /** Closing scanScope interrupts the scan and waits for its finalizers. */
  private readonly scanHandle: FiberHandle.FiberHandle<unknown, unknown>
  /** Concurrent closes join the same fiber. */
  private closeFiber: Fiber.Fiber<void, unknown> | null = null
  private closed = false

  constructor(init: DbWorkerData, emit: DbWorkerEmit, deps: DbWorkerDeps) {
    this.dataDir = init.dataDir
    this.cacheDir = init.cacheDir
    this.emit = emit
    this.runtime = deps.runtime
    this.readSettingsInfo = deps.readSettingsInfo ?? settingsInfoEffect
    this.scanHandle = Effect.runSync(Scope.provide(FiberHandle.make<unknown, unknown>(), this.scanScope))
    void this.scheduleCadence()
    // Not awaited: readers use the cached rate or USD until an event brings the fresh one.
    this.startBackgroundFx(this.refreshFxOnCadence())
  }

  private performScan(
    options: { provider?: string } | undefined,
    emit: (progress: ScanProgress) => void,
  ): ReturnType<typeof scanLedger> {
    return scanLedger(options, emit)
  }

  /**
   * Building the workflow waits for the fiber to start, so an abort that wins admission never
   * starts the scan.
   */
  private scanLifecycle(
    owner: ActiveScan,
    options: { provider?: string } | undefined,
  ): Effect.Effect<ScanMetadata, unknown, ScanRequirements> {
    const emit = (progress: ScanProgress): void => this.emit({ event: 'scan:progress', manual: owner.manual, progress })
    return Effect.suspend(() => this.performScan(options, emit)).pipe(
      Effect.tap(metadata =>
        Effect.sync(() => {
          this.lastScanMetadata = metadata
          this.emit({ event: 'store:changed', metadata })
          this.emitScanFinish(metadata)
        }),
      ),
    )
  }

  private reportScanFailure(owner: ActiveScan, cause: Cause.Cause<unknown>): void {
    const aborted = isScanAbortCause(cause)
    if (owner.manual) {
      this.emit({ event: 'scan:error', manual: true, message: aborted ? SCAN_ABORTED_MESSAGE : SCAN_FAILURE_MESSAGE })
    } else {
      this.emit({ event: 'scan:idle' })
    }
    this.emitScanFailure(aborted ? abortedScanError() : Cause.squash(cause))
  }

  /**
   * Run uninterruptibly: an admitted owner must always get its fiber. The owner is released when
   * the fiber exits, so a new scan never overlaps the finalizers of the previous one.
   */
  private admitScan(
    manual: boolean,
    options: { provider?: string } | undefined,
  ): Effect.Effect<Fiber.Fiber<unknown, unknown> | null, never, ScanRequirements> {
    return Effect.suspend(() => {
      const owner: ActiveScan = { manual, abortRequested: false }
      this.activeScan = owner
      const release = (): void => {
        if (this.activeScan === owner) this.activeScan = null
      }
      const settle = (exit: Exit.Exit<unknown, unknown>): void => {
        try {
          if (Exit.isFailure(exit)) this.reportScanFailure(owner, exit.cause)
        } finally {
          release()
        }
      }
      return Effect.sync(() => this.emitScanStart(options?.provider)).pipe(
        Effect.andThen(
          Effect.suspend(() => {
            // An abort or shutdown can arrive while the start event is emitted, before there is a
            // fiber to interrupt.
            if (this.closed || owner.abortRequested) {
              settle(Exit.failCause(Cause.interrupt()))
              return Effect.succeed(null)
            }
            return FiberHandle.run(this.scanHandle, this.scanLifecycle(owner, options), {
              startImmediately: false,
            }).pipe(Effect.tap(fiber => Effect.sync(() => fiber.addObserver(settle))))
          }),
        ),
        Effect.onExit(exit => (Exit.isFailure(exit) ? Effect.sync(release) : Effect.void)),
      )
    })
  }

  /** Closed by backgroundScope. */
  private startBackgroundFx(work: Effect.Effect<void, SqlError | SchemaError, HttpFetch | FxRates>): void {
    if (this.closed) return
    const observed = work.pipe(
      Effect.catch(failure =>
        Effect.logError('Currency refresh failed').pipe(
          Effect.annotateLogs({ event: 'currency.refresh.error', op: 'currency.refresh', code: failure._tag }),
        ),
      ),
    )
    this.runtime.runSync(Effect.forkIn(observed, this.backgroundScope, { startImmediately: true }))
  }

  private emitScanStart(provider?: string): void {
    this.emit({
      event: 'oplog',
      level: 'info',
      logEvent: 'scan.start',
      fields: provider ? { op: 'scan', provider } : { op: 'scan' },
    })
  }

  private emitScanFinish(metadata: ScanMetadata): void {
    for (const record of buildScanSummaryRecords(metadata)) {
      this.emit({ event: 'oplog', level: record.level, logEvent: record.logEvent, fields: record.fields })
    }
    this.drainQueuedLogs()
  }

  private emitScanFailure(err: unknown): void {
    if (err instanceof ScanAbortedError) {
      this.emit({ event: 'oplog', level: 'warn', logEvent: 'scan.abort', fields: { op: 'scan', code: 'aborted' } })
    } else {
      this.emit({
        event: 'oplog',
        level: 'error',
        logEvent: 'scan.error',
        fields: { op: 'scan', code: fileErrorCode(err, 'failed') },
      })
    }
    this.drainQueuedLogs()
  }

  /** Provider, basename and code only: never contents or full paths. */
  private drainQueuedLogs(): void {
    for (const queued of takeQueuedLogRecords()) {
      this.emit({ event: 'oplog', level: queued.level, logEvent: queued.logEvent, fields: { ...queued.fields } })
    }
  }

  /** A tick while a scan is in flight coalesces into it. */
  private triggerBackgroundScanEffect(): Effect.Effect<void, never, ScanRequirements> {
    return Effect.uninterruptible(
      Effect.suspend(() =>
        this.closed || this.activeScan !== null ? Effect.void : Effect.asVoid(this.admitScan(false, undefined)),
      ),
    )
  }

  private scheduleCadenceEffect(): Effect.Effect<void, SqlError | SchemaError, LedgerConfig | ScanRequirements> {
    const backgroundScope = this.backgroundScope
    const nextGeneration = (): { generation: number; previous: Fiber.Fiber<unknown, never> | null } => {
      const generation = ++this.cadenceGeneration
      const previous = this.cadenceFiber
      this.cadenceFiber = null
      return { generation, previous }
    }
    const isStale = (generation: number): boolean => this.closed || generation !== this.cadenceGeneration
    const install = (fiber: Fiber.Fiber<unknown, never>): void => {
      this.cadenceFiber = fiber
    }
    const runTick = (): Effect.Effect<void, never, LedgerConfig | ScanRequirements> => {
      this.startBackgroundFx(this.refreshFxOnCadence())
      return this.triggerBackgroundScanEffect()
    }
    const tick = Effect.suspend(runTick)
    return Effect.gen(function* () {
      const { generation, previous } = yield* Effect.sync(nextGeneration)
      if (previous) yield* Fiber.interrupt(previous)
      if (yield* Effect.sync(() => isStale(generation))) return

      const config = yield* LedgerConfig
      const ms = resolveCadenceMs(yield* config.getRefreshCadence())
      if (ms === null) return
      // `spaced`, not `fixed`: with jitter, `fixed` fires catch-up ticks and roughly doubles the
      // background scans. Cron does not fit: it has no 30 s resolution and follows the wall clock.
      // Each tick also refreshes the currency rate (ADR 0009).
      const cadence = Effect.sleep(ms).pipe(
        Effect.andThen(Effect.repeat(tick, Schedule.spaced(ms).pipe(Schedule.jittered))),
      )
      const fiber = yield* Effect.forkIn(cadence, backgroundScope, { startImmediately: true })
      yield* Effect.sync(() => install(fiber))
    })
  }

  private async scheduleCadence(): Promise<void> {
    await this.runtime.runPromise(this.scheduleCadenceEffect())
  }

  /** Emits only when the rate changed, so a short cadence does not re-render every window. */
  private refreshFxOnCadence(): Effect.Effect<void, SqlError | SchemaError, HttpFetch | FxRates> {
    const emit = this.emit
    const isClosed = (): boolean => this.closed
    return Effect.gen(function* () {
      const rates = yield* FxRates
      const code = yield* rates.getDisplayCurrency()
      const before = isValidCurrencyCode(code) && code !== 'USD' ? yield* rates.getCurrencyRate(code) : null
      const after = yield* refreshFxRateWithRates(code)
      if (!isClosed() && (after.rate !== (before?.rate ?? 1) || after.updatedAt !== before?.updatedAt)) {
        yield* Effect.sync(() => emit({ event: 'currency:changed', currency: after }))
      }
    })
  }

  private provideRuntime<A, E, R extends EngineServices>(
    effect: Effect.Effect<A, E, R>,
  ): Effect.Effect<A, E | SqlError> {
    return Effect.flatMap(this.runtime.contextEffect, services => Effect.provide(effect, services)) as Effect.Effect<
      A,
      E | SqlError
    >
  }

  /** Shutdown is not traced: it disposes the runtime that holds the tracer. */
  dispatchEffect(call: DbWorkerCall): Effect.Effect<unknown, unknown> {
    if (this.closed && call.tag !== 'worker:shutdown') return Effect.fail(DbWorkerShuttingDownError.make())
    if (call.tag === 'worker:shutdown') return this.operation(call)
    const op = `rpc.worker.${call.tag}`
    return this.provideRuntime(
      Effect.withSpan(
        Effect.suspend(() => this.operation(call)),
        op,
        {
          kind: 'server',
          attributes: { 'rpc.group': 'worker', 'rpc.method': call.tag },
          captureStackTrace: false,
        },
      ),
    )
  }

  /** TypeScript cannot correlate the tag and the payload of the call union. */
  private operation(call: DbWorkerCall): Effect.Effect<unknown, unknown> {
    const handler = this.operations[call.tag] as (payload: unknown) => Effect.Effect<unknown, unknown>
    return handler(call.payload)
  }

  private readonly operations: OperationHandlers<typeof WorkerRpcGroup> = {
    ...this.lifecycleOperations(),
    ...this.queryOperations(),
    ...this.configOperations(),
    ...this.scanOperations(),
    ...this.settingsOperations(),
    ...this.currencyOperations(),
  }

  /** Closes the ledger only after the outstanding scan and FX requests have settled. */
  private lifecycleOperations(): OperationHandlers<typeof WorkerLifecycleRpcs> {
    return {
      'worker:shutdown': () => Effect.as(this.closeEffect(), null),
    }
  }

  /** A failure is logged here, before it crosses the RPC boundary without its cause. */
  private queryOperations(): OperationHandlers<typeof WorkerQueryRpcs> {
    const query =
      <Tag extends LedgerQueryTag>(tag: Tag) =>
      (payload: DbWorkerPayload<Tag>): Effect.Effect<unknown, unknown> =>
        this.provideRuntime(
          // The tag and its payload come from the same record entry.
          ledgerQueryRequest({ tag, payload } as DbWorkerCall<LedgerQueryTag>).pipe(
            Effect.tapError(error =>
              Effect.logError('ledger.query.error').pipe(
                Effect.annotateLogs({ event: 'ledger.query.error', op: 'ledger.query', code: logCodeFor(error) }),
                Effect.catchCause(() => Effect.void),
              ),
            ),
          ),
        )
    return {
      'store:views': query('store:views'),
      'store:projects': query('store:projects'),
      'store:sessions': query('store:sessions'),
      'store:session': query('store:session'),
      'store:analytics': query('store:analytics'),
      'overview:query': query('overview:query'),
      'sessions:view': query('sessions:view'),
      'pullRequests:view': query('pullRequests:view'),
      'spend:view': query('spend:view'),
      'models:view': query('models:view'),
      'compare:view': query('compare:view'),
      'optimize:view': query('optimize:view'),
      'optimize:yield': query('optimize:yield'),
      'skills:view': query('skills:view'),
      'store:search': query('store:search'),
      'export:csv': query('export:csv'),
      'export:json': query('export:json'),
      'ledger-mcp:scope': query('ledger-mcp:scope'),
      'ledger-mcp:calls': query('ledger-mcp:calls'),
    }
  }

  private configOperations(): OperationHandlers<typeof WorkerConfigRpcs> {
    const config =
      <Tag extends LedgerConfigTag>(tag: Tag) =>
      (payload: DbWorkerPayload<Tag>): Effect.Effect<unknown, unknown> =>
        // The tag and its payload come from the same record entry.
        this.provideRuntime(ledgerConfigRequest({ tag, payload } as DbWorkerCall<LedgerConfigTag>, this.configChanged))
    return {
      'skills:dismiss': config('skills:dismiss'),
      'models:addAlias': config('models:addAlias'),
      'models:getAliases': config('models:getAliases'),
      'models:removeAlias': config('models:removeAlias'),
      'models:getPriceOverrides': config('models:getPriceOverrides'),
      'models:removePriceOverride': config('models:removePriceOverride'),
      'models:setPrice': config('models:setPrice'),
      'ledger-mcp:startup:get': config('ledger-mcp:startup:get'),
      'ledger-mcp:startup:set': config('ledger-mcp:startup:set'),
      'cadence:get': () => this.provideRuntime(Effect.flatMap(LedgerConfig, config => config.getRefreshCadence())),
      'cadence:set': ({ value }) => {
        const reschedule = this.scheduleCadenceEffect()
        const configChanged = this.configChanged
        return this.provideRuntime(
          Effect.gen(function* () {
            yield* setRefreshCadence(value)
            yield* configChanged
            yield* reschedule
            const config = yield* LedgerConfig
            return yield* config.getRefreshCadence()
          }),
        )
      },
    }
  }

  private scanOperations(): OperationHandlers<typeof WorkerScanRpcs> {
    return {
      // A scan already in flight is not a failure: its events arrive on their own, so the renderer
      // must not show an error. The fiber belongs to scanHandle, so a caller that stops waiting
      // leaves the scan running.
      'scan:start': options =>
        this.provideRuntime(
          Effect.uninterruptibleMask(restore =>
            Effect.gen({ self: this }, function* () {
              if (this.activeScan !== null) return { ok: false, alreadyRunning: true }
              const fiber = yield* this.admitScan(true, options)
              if (!fiber) return manualScanResult(Exit.failCause(Cause.interrupt()))
              return manualScanResult(yield* restore(Fiber.await(fiber)))
            }),
          ),
        ),

      'scan:active': () => Effect.sync(() => this.activeScan !== null),

      // Waits until the scan fiber has finished. An owner without a fiber yet records the request
      // instead.
      'scan:abort': () =>
        Effect.suspend(() => {
          if (this.activeScan) this.activeScan.abortRequested = true
          return Effect.as(FiberHandle.clear(this.scanHandle), null)
        }),

      'store:status': () => {
        const metadata = this.lastScanMetadata
        return this.provideRuntime(
          Effect.flatMap(LedgerQueries, queries => queries.hasSources()).pipe(
            Effect.map(hasRows => ({ scanned: hasRows || metadata !== null, ...(metadata ? { metadata } : {}) })),
          ),
        )
      },
    }
  }

  private settingsOperations(): OperationHandlers<typeof WorkerSettingsRpcs> {
    return {
      'settings:info': () => this.provideRuntime(settingsInfoEffect(this.dataDir, this.cacheDir)),

      'settings:clear': () => {
        const emit = this.emit
        const resetMetadata = Effect.sync(() => {
          this.lastScanMetadata = null
        })
        const settingsInfo = Effect.suspend(() => this.readSettingsInfo(this.dataDir, this.cacheDir))
        return this.provideRuntime(
          Effect.gen(function* () {
            yield* clearLedger()
            yield* resetMetadata
            yield* Effect.sync(() => emit({ event: 'ledger:reset' }))
            return yield* settingsInfo
          }),
        )
      },

      /**
       * Must run on this worker: the pricing table is module state, and main would update a copy
       * nothing reads.
       */
      'pricing:refresh': () =>
        this.provideRuntime(
          refreshPricingNowEffect().pipe(
            Effect.andThen(this.configChanged),
            Effect.map(() => ({ ok: true as const })),
            Effect.catch(() => Effect.succeed({ ok: false as const, error: PRICING_REFRESH_FAILURE_MESSAGE })),
          ),
        ),
    }
  }

  private currencyOperations(): OperationHandlers<typeof WorkerCurrencyRpcs> {
    return {
      /** Cached rate only; never touches the network. */
      'currency:get': () => this.provideRuntime(queryActiveCurrency()),

      /**
       * Returns at once; a missing or stale rate is fetched in the background and announced with
       * `currency:changed`.
       */
      'currency:set': ({ code }) => {
        // Validated by selectDisplayCurrency.
        const emit = this.emit
        const isClosed = (): boolean => this.closed
        return this.provideRuntime(
          Effect.gen({ self: this }, function* () {
            const selected = yield* selectDisplayCurrency(code)
            // `currency:changed` waits for the exchange rate, which may never arrive.
            yield* this.configChanged
            yield* Effect.sync(() =>
              this.startBackgroundFx(
                Effect.gen(function* () {
                  const currency = yield* refreshFxRateWithRates(code)
                  if (!isClosed()) yield* Effect.sync(() => emit({ event: 'currency:changed', currency }))
                }),
              ),
            )
            return selected
          }),
        )
      },

      'currency:list': () => Effect.sync(() => listCurrencies() satisfies CurrencyOption[]),
    }
  }

  /**
   * For tests: the payload is not decoded, so tests can reach the application validators with
   * values the schema would refuse.
   */
  dispatch(op: string, args: unknown[]): Promise<unknown> {
    const call = legacyWorkerPayload(op, args)
    if (!call) return Promise.reject(new Error(`unknown db-worker op: ${op}`))
    return Effect.runPromise(this.dispatchEffect(call as DbWorkerCall))
  }

  private closeEffect(): Effect.Effect<void> {
    if (this.closeFiber)
      return Fiber.join(this.closeFiber).pipe(
        Effect.asVoid,
        Effect.catchCause(() => Effect.void),
      )
    this.closed = true
    this.cadenceGeneration++
    this.cadenceFiber = null
    const backgroundScope = this.backgroundScope
    const scanScope = this.scanScope
    const disposeRuntime = this.runtime.disposeEffect
    const shutdown = Effect.gen(function* () {
      yield* Scope.close(backgroundScope, Exit.void)
      // Waits for the scan finalizers before the SQL runtime is released.
      yield* Scope.close(scanScope, Exit.void)
      yield* disposeRuntime
    })
    const closeFiber = this.runtime.runFork(shutdown)
    this.closeFiber = closeFiber
    return Fiber.join(closeFiber).pipe(
      Effect.asVoid,
      Effect.catchCause(() => Effect.void),
    )
  }

  close(): Promise<void> {
    return Effect.runPromise(this.closeEffect())
  }
}
