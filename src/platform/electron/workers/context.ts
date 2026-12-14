import * as Cause from 'effect/Cause'
import * as Effect from 'effect/Effect'
import * as Exit from 'effect/Exit'
import * as Fiber from 'effect/Fiber'
import * as FiberHandle from 'effect/FiberHandle'
import * as Schedule from 'effect/Schedule'
import type { SchemaError } from 'effect/Schema'
import * as Scope from 'effect/Scope'
import type { SqlError } from 'effect/sql/SqlError'
import type * as RpcGroup from 'effect/rpc/RpcGroup'

import { clearLedger } from '@/core/application/commands/clear-ledger.js'
import { queryActiveCurrency, selectDisplayCurrency } from '@/core/application/commands/currency-commands.js'
import { setRefreshCadence } from '@/core/application/commands/ledger-config-commands.js'
import { scanLedger } from '@/core/application/commands/scan-ledger.js'
import { abortedScanError, hasScanAbortCause } from '@/core/ingestion/reconciliation/scan-control.js'
import type { AppConfig } from '@/infrastructure/config/app-config.js'
import { settingsInfoEffect } from '@/infrastructure/filesystem/settings-info.js'
import { resolveCadenceMs } from '@/core/domain/sessions/cadence.js'
import {
  type CurrencyOption,
  FxRates,
  isValidCurrencyCode,
  listCurrencies,
  refreshFxRateWithRates,
} from '@/infrastructure/pricing/fx.js'
import { logCodeFor } from '@/infrastructure/logging/operational-log.js'
import type { HttpFetch } from '@/infrastructure/ingestion/fetch-utils.js'
import { fileErrorCode, takeQueuedLogRecords } from '@/infrastructure/ingestion/file-errors.js'
import { refreshPricingNowEffect } from '@/infrastructure/pricing/models.js'
import {
  buildScanSummaryRecords,
  ScanAbortedError,
  type ScanMetadata,
  type ScanProgress,
} from '@/infrastructure/ingestion/scan.js'
import { LedgerConfig, LedgerQueries } from '@/core/ports/repository.js'
import type { EngineRuntime, EngineServices } from '@/infrastructure/runtime/engine-runtime.js'
import { type LedgerConfigTag, ledgerConfigRequest } from '@/platform/electron/workers/config-dispatch.js'
import type { DbWorkerData, DbWorkerEvent } from '@/platform/electron/workers/protocol.js'
import { type LedgerQueryTag, ledgerQueryRequest } from '@/platform/electron/workers/query-dispatch.js'
import {
  type DbWorkerCall,
  type DbWorkerPayload,
  type DbWorkerTag,
  legacyWorkerPayload,
} from '@/platform/electron/workers/rpc-operations.js'
import { DbWorkerShuttingDownError } from '@/platform/electron/workers/rpc-errors.js'
import {
  type WorkerConfigRpcs,
  type WorkerCurrencyRpcs,
  type WorkerLifecycleRpcs,
  type WorkerQueryRpcs,
  type WorkerRpcGroup,
  type WorkerScanRpcs,
  type WorkerSettingsRpcs,
} from '@/shared/rpc/worker.js'

export type DbWorkerEmit = (event: DbWorkerEvent) => void

const SCAN_FAILURE_MESSAGE = 'The scan failed.'
const SCAN_ABORTED_MESSAGE = 'scan aborted'
const PRICING_REFRESH_FAILURE_MESSAGE = 'Pricing refresh failed.'

/**
 * The composition root supplies the runtime that owns the worker's SQL client
 * and application capabilities. Tests can substitute services in that runtime.
 */
export interface DbWorkerDeps {
  readonly runtime: EngineRuntime
  /** Testable boundary for the fallible post-clear response hydration. */
  readonly readSettingsInfo?: (dataDir: string, cacheDir: string) => Effect.Effect<unknown, unknown, AppConfig>
}

/** The single-flight owner of the running scan: set when the scan is admitted,
 * cleared when its fiber has finished. */
interface ActiveScan {
  readonly manual: boolean
  /** An abort that arrived before the scan fiber was forked. */
  abortRequested: boolean
}

type ManualScanResult = { ok: boolean; aborted?: boolean; error?: string }

/** scan:abort and shutdown interrupt the scan fiber; a cooperative
 * ScanAbortedError still reads as an abort. */
function isScanAbortCause(cause: Cause.Cause<unknown>): boolean {
  return Cause.hasInterrupts(cause) || hasScanAbortCause(cause)
}

function manualScanResult(exit: Exit.Exit<unknown, unknown>): ManualScanResult {
  if (Exit.isSuccess(exit)) return { ok: true }
  const aborted = isScanAbortCause(exit.cause)
  return { ok: false, aborted, error: aborted ? SCAN_ABORTED_MESSAGE : SCAN_FAILURE_MESSAGE }
}

/** One handler per unary operation of a worker RPC group: a missing or extra
 * tag is a type error. The readiness probe and the event stream belong to the
 * RPC server, not the context. */
type OperationHandlers<Group extends RpcGroup.Any> = {
  readonly [Tag in Extract<RpcGroup.Rpcs<Group>['_tag'], DbWorkerTag>]: (
    payload: DbWorkerPayload<Tag>,
  ) => Effect.Effect<unknown, unknown>
}

type ScanRequirements = ReturnType<typeof scanLedger> extends Effect.Effect<unknown, unknown, infer R> ? R : never

/**
 * Everything the old main process owned around the ledger, now running on the
 * db-worker thread: the scan lifecycle, the background cadence, and every
 * query-time view builder over the store the root hands in. The main process
 * only forwards renderer IPC here and relays the emitted broadcasts to
 * windows — so a scan or a heavy aggregation blocks this thread, never the main
 * event loop.
 */
export class DbWorkerContext {
  private runtime: EngineRuntime
  private dataDir: string
  private cacheDir: string
  private emit: DbWorkerEmit
  private readSettingsInfo: NonNullable<DbWorkerDeps['readSettingsInfo']>
  /** The most recent completed scan's metadata — the `getScanStatus()` answer
   * and the `store:changed` payload (ADR 0004). In-memory only. */
  private lastScanMetadata: ScanMetadata | null = null
  /** The single-flight owner stays installed until its scan fiber has
   * finished, finalizers included; its manual/background event ownership
   * travels with that run. */
  private activeScan: ActiveScan | null = null
  private cadenceFiber: Fiber.Fiber<unknown, never> | null = null
  private cadenceGeneration = 0
  private readonly backgroundScope = Scope.makeUnsafe()
  private readonly scanScope = Scope.makeUnsafe()
  /** Holds the running scan's fiber. scan:abort interrupts it; closing
   * scanScope interrupts it and waits for its finalizers. */
  private readonly scanHandle: FiberHandle.FiberHandle<unknown, unknown>
  /** Idempotent shutdown: first `close()` forks the shutdown Effect into
   * `closeFiber`; concurrent/second closes join the same fiber. */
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
    // Prime the FX side-table for the persisted display currency at startup,
    // non-blocking: readers use the cached rate (or USD) meanwhile, and an
    // event lands the fresh rate if the cache was stale.
    this.startBackgroundFx(this.refreshFxOnCadence())
  }

  // ── Scan pipeline ───────────────────────────────────────────────────

  /** The application workflow; scan:abort interrupts the fiber running it. */
  private performScan(
    options: { provider?: string } | undefined,
    emit: (progress: ScanProgress) => void,
  ): ReturnType<typeof scanLedger> {
    return scanLedger(options, emit)
  }

  /** One scan and its success events. It runs as the fiber in scanHandle, so
   * scan:abort and shutdown stop it by interruption. Building the workflow is
   * deferred until the fiber starts: an abort that wins admission never
   * starts the scan. */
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

  /** Installs the owner and forks its scan into scanHandle. When the fiber
   * exits (even interrupted before it started) its failure is reported and
   * the owner released, so a replacement scan never overlaps a scan that is
   * still running its finalizers. Run it uninterruptibly: an admitted owner
   * must always get its fiber. */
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
            // scan:abort or shutdown can arrive while the start event is
            // emitted, before there is a fiber to interrupt: the scan then
            // ends as aborted without starting.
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

  /** Startup, cadence and selection refreshes share the worker's HttpFetch
   * and FxRates services. backgroundScope owns their shutdown. */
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

  /** Operational-log forwards (#128): scan lifecycle over the existing host
   * event channel. Main files each `oplog` via the shared seam with
   * `context: 'worker'` — allowlisted fields only. */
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
    // Native scan lifecycles pass their normalized failure to this synchronous
    // event emitter. TaggedError class identity preserves the abort record.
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

  /** Files the file-error outbox queued during the scan (provider + basename
   * + code, never contents or full paths). */
  private drainQueuedLogs(): void {
    for (const queued of takeQueuedLogRecords()) {
      this.emit({ event: 'oplog', level: queued.level, logEvent: queued.logEvent, fields: { ...queued.fields } })
    }
  }

  /** Fires on the configured cadence (ADR 0004). A tick while a scan is in
   * flight coalesces into it. */
  private triggerBackgroundScanEffect(): Effect.Effect<void, never, ScanRequirements> {
    return Effect.uninterruptible(
      Effect.suspend(() =>
        this.closed || this.activeScan !== null ? Effect.void : Effect.asVoid(this.admitScan(false, undefined)),
      ),
    )
  }

  /** (Re)schedules the background scan in the worker scope from the persisted
   * cadence. Ticks remain delayed and fixed-rate; scan coalescing stays in
   * triggerBackgroundScanEffect. */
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
      if (ms === null) return // Manual: no background timer
      // Scheduling-hygiene verdicts (Wave 7 §4.4 — the "Schedule retry/jitter
      // + Cron" item, closed honestly):
      // - Cron evaluated, rejected: Unix Cron is minute-resolution, so the
      //   30s preset is below Cron resolution; and even with Effect Cron's
      //   optional seconds field, Cron expresses wall-clock times, not
      //   fixed-rate intervals — mapping the preset family
      //   (30s/1m/3m/5m/10m + manual=null) to Cron would align ticks to the
      //   wall clock (plus timezone/DST handling) and change tick semantics,
      //   with `manual` having no Cron meaning at all. `Schedule` ticks stay.
      // - Carrier `spaced`, not `fixed`: `fixed` phase-locks ticks to a grid
      //   and fires catch-up ticks for jitter-induced phase lag — measured 22
      //   ticks vs 10 nominal over 300s virtual with `fixed+jittered`
      //   (TestClock, instant ticks), i.e. ~2.2x background scans in
      //   fast-scan regimes. `spaced+jittered` measures exactly nominal (10
      //   vs 10) with the same ±20% mean-preserving spread, so fleet/host
      //   timers decorrelate instead of re-aligning to one grid. First tick
      //   stays exact via the leading sleep; coalescing, generation,
      //   staleness, and manual=null are untouched.
      // The FX background job rides the same repurposed cadence as the scan
      // trigger (ADR 0009): each tick also refreshes the selected currency's
      // rate when it is missing or older than 24h. HTTP failures retain their
      // cached fallback; storage failures are logged by startBackgroundFx.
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

  /** The FX half of the background cadence tick (and the startup prime):
   * refresh the selected currency's cached rate when stale, and emit the
   * result only when the rate actually changed — so a minute cadence doesn't
   * spam re-renders while the 24h cache is still fresh. Fiber interruption
   * (backgroundScope close) aborts the underlying fetch via HttpFetch —
   * no manual AbortSignal plumbing. */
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

  // ── Settings helpers ────────────────────────────────────────────────

  // ── Op dispatch (one arm per renderer IPC channel that touches data) ──

  private provideRuntime<A, E, R extends EngineServices>(
    effect: Effect.Effect<A, E, R>,
  ): Effect.Effect<A, E | SqlError> {
    return Effect.flatMap(this.runtime.contextEffect, services => Effect.provide(effect, services)) as Effect.Effect<
      A,
      E | SqlError
    >
  }

  /** Typed operation entry for the worker RPC handlers. Each request runs in a
   * `rpc.worker.<tag>` server span on the worker runtime, whose Operational
   * tracer files it at `debug` like the main RpcInstrumentation spans (packaged
   * builds drop it). Shutdown is not traced: it disposes that runtime. */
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

  /** Runs one call through its handler. The tag selects both the handler and
   * its payload type; TypeScript cannot correlate the two members of the
   * closed call union. */
  private operation(call: DbWorkerCall): Effect.Effect<unknown, unknown> {
    const handler = this.operations[call.tag] as (payload: unknown) => Effect.Effect<unknown, unknown>
    return handler(call.payload)
  }

  /** Every operation of the worker group, merged from the per-service
   * records; the type requires one handler per unary tag. */
  private readonly operations: OperationHandlers<typeof WorkerRpcGroup> = {
    ...this.lifecycleOperations(),
    ...this.queryOperations(),
    ...this.configOperations(),
    ...this.scanOperations(),
    ...this.settingsOperations(),
    ...this.currencyOperations(),
  }

  /** Graceful shutdown (quit path): stop background work and close the
   * ledger after its outstanding scan and FX requests have settled. */
  private lifecycleOperations(): OperationHandlers<typeof WorkerLifecycleRpcs> {
    return {
      'worker:shutdown': () => Effect.as(this.closeEffect(), null),
    }
  }

  /** Application queries; a failure is filed to the operational log before it
   * crosses the RPC boundary. */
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

  /** Ledger configuration commands and reads, plus the refresh cadence, whose
   * change reschedules the background scan. */
  private configOperations(): OperationHandlers<typeof WorkerConfigRpcs> {
    const configChanged = Effect.sync(() => this.emit({ event: 'config:changed' }))
    const config =
      <Tag extends LedgerConfigTag>(tag: Tag) =>
      (payload: DbWorkerPayload<Tag>): Effect.Effect<unknown, unknown> =>
        // The tag and its payload come from the same record entry.
        this.provideRuntime(ledgerConfigRequest({ tag, payload } as DbWorkerCall<LedgerConfigTag>, configChanged))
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
        return this.provideRuntime(
          Effect.gen(function* () {
            yield* setRefreshCadence(value)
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
      // A scan is already in flight (background cadence or a concurrent call).
      // This is NOT a failure: its progress and store:changed events will land
      // on their own, so the renderer must not surface an error box or a retry
      // button for it — hence the explicit flag instead of an error string.
      // Coalescing retains ownership through parser Promise drainage.
      // The scan fiber belongs to scanHandle, not to this request: a caller
      // that stops waiting leaves the scan running.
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

      /** Whether a scan (manual or background) is in flight — the worker owns
       * the scan, so it is the one authority; a window reads it once at boot
       * and follows the broadcast lifecycle from there. */
      'scan:active': () => Effect.sync(() => this.activeScan !== null),

      // Interrupts the scan fiber and waits until it has finished; its
      // completion events report the abort. An owner admitted without a
      // fiber yet records the request instead.
      'scan:abort': () =>
        Effect.suspend(() => {
          if (this.activeScan) this.activeScan.abortRequested = true
          return Effect.as(FiberHandle.clear(this.scanHandle), null)
        }),

      /** Scan status (ADR 0004): the most recent completed scan's metadata,
       * or a "never scanned" sentinel when the ledger has no rows at all. */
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

      /** Pricing-table live refresh. NOTE: the pricing table is module-level
       * in-memory state (pipeline/models.ts), so the refresh MUST run on the
       * thread that scans — this worker — or it would update a copy nothing
       * reads. `HttpFetch` and `AppConfig` come from the worker runtime, so a test can
       * substitute either without touching this handler; the `{ok:true}` /
       * `{ok:false, error}` envelopes are unchanged. */
      'pricing:refresh': () =>
        this.provideRuntime(
          refreshPricingNowEffect().pipe(
            Effect.map(() => ({ ok: true as const })),
            Effect.catch(() => Effect.succeed({ ok: false as const, error: PRICING_REFRESH_FAILURE_MESSAGE })),
          ),
        ),
    }
  }

  private currencyOperations(): OperationHandlers<typeof WorkerCurrencyRpcs> {
    return {
      /** The active display currency (ADR 0009): the persisted code plus its
       * CACHED rate from the FX side-table. Never touches the network. */
      'currency:get': () => this.provideRuntime(queryActiveCurrency()),

      /** Select a display currency (ADR 0009): persists the choice, kicks off a
       * non-blocking Frankfurter refresh in the background when the cached rate
       * is missing/stale, and returns the current state immediately — readers
       * keep working on the last cached rate (or USD) while the fetch runs.
       * When the fetch lands, `currency:changed` is emitted. */
      'currency:set': ({ code }) => {
        // Validated by selectDisplayCurrency.
        const emit = this.emit
        const isClosed = (): boolean => this.closed
        return this.provideRuntime(
          Effect.gen({ self: this }, function* () {
            const selected = yield* selectDisplayCurrency(code)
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

      /** The full ISO 4217 currency list (162 codes) for the Settings selector. */
      'currency:list': () => Effect.sync(() => listCurrencies() satisfies CurrencyOption[]),
    }
  }

  /** Positional Promise facade for local tests. The payload is mapped, not
   * decoded: the RPC server decodes it in production, and these tests reach
   * the application validators with values a schema would refuse. */
  dispatch(op: string, args: unknown[]): Promise<unknown> {
    const call = legacyWorkerPayload(op, args)
    if (!call) return Promise.reject(new Error(`unknown db-worker op: ${op}`))
    return Effect.runPromise(this.dispatchEffect(call as DbWorkerCall))
  }

  /** Stop background work and close the store after scans/FX settle. Idempotent. */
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
      // Closing the scan scope closes scanHandle, which interrupts the running
      // scan and waits for its finalizers before the SQL runtime is released.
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
