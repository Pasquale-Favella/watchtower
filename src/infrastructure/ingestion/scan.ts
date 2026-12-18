import * as Cause from 'effect/Cause'
import * as Clock from 'effect/Clock'
import * as Effect from 'effect/Effect'
import * as Exit from 'effect/Exit'
import * as FileSystem from 'effect/FileSystem'

import { ScanAbortedError } from '@/core/ingestion/reconciliation/scan-control.js'
import { AppConfig } from '@/infrastructure/config/app-config.js'
import { HttpFetch } from '@/infrastructure/ingestion/fetch-utils.js'
import type { DeltaHandler } from '@/infrastructure/ingestion/parser.js'
import { parseAllSessionsEffect } from '@/infrastructure/ingestion/parser.js'
import { OperationalLog, SCAN_DURATION_COUNTER } from '@/infrastructure/logging/operational-log.js'
import { captureScanPricing, loadPricingEffect } from '@/infrastructure/pricing/models.js'
import type { ProviderScanServices } from '@/infrastructure/provider-adapters/types.js'
import type { PerProviderPort, ScanMetadata, ScanOptions, ScanProgress } from '@/shared/schemas/scan.js'

export { ScanAbortedError } from '@/core/ingestion/reconciliation/scan-control.js'
export type { PerProviderPort, ScanMetadata, ScanOptions, ScanProgress, ScanStage } from '@/shared/schemas/scan.js'

type ScanDurationOutcome = 'success' | 'aborted' | 'failed'

function isScanAbortedError(err: unknown): boolean {
  if (err instanceof ScanAbortedError) return true
  return typeof err === 'object' && err !== null && (err as { _tag?: unknown })._tag === 'ScanAbortedError'
}

/** Maps a finished scan `Exit` to the duration-counter outcome label
 * (labels only, no payloads). Success → `success`; failure whose cause
 * contains `ScanAbortedError` (typed abort) or an interruption (scan:abort
 * interrupts the scan fiber) → `aborted`; every other failure or defect → `failed`.
 * Defects stay in `Cause` — this only reads the exit for the label, never
 * converts. Pure (unit-testable via `Exit`). */
function outcomeForScanExit(exit: Exit.Exit<unknown, unknown>): ScanDurationOutcome {
  if (Exit.isSuccess(exit)) return 'success'
  const cause = exit.cause as Cause.Cause<unknown>
  if (Cause.hasInterrupts(cause)) return 'aborted'
  for (const reason of cause.reasons) {
    if (reason._tag === 'Fail' && isScanAbortedError((reason as { error: unknown }).error)) return 'aborted'
  }
  return 'failed'
}

/** Files `SCAN_DURATION_COUNTER` for one finished scan (Wave 5 counter
 * wiring). Amount is wall duration in ms; fields are outcome labels only
 * (`op: 'scan'` + `outcome`) — never payloads, never paths. `outcome` is
 * allowlisted BY VALUE in `sanitizeOperationalRecord`
 * (`ALLOWED_ENUM_FIELDS.outcome`, transcribed from the `ScanDurationOutcome`
 * union above), so the dimension now reaches the file for a real breakdown
 * while any non-member is still dropped exactly like a free-text field — the
 * same closed treatment the probe slice's `status` and the fetch slice's
 * `reason` now have. Never throws (mirrors the probe/fetch `catchCause`
 * guard) so forked scan fibers are never broken by logging. Clock source is
 * `Clock.currentTimeMillis` so `TestClock` governs duration in tests. */
const fileScanDuration = Effect.fnUntraced(function* (
  start: number,
  exit: Exit.Exit<unknown, unknown>,
): Effect.fn.Return<void, never, OperationalLog> {
  const oplog = yield* OperationalLog
  const end = yield* Clock.currentTimeMillis
  const duration = Math.max(0, end - start)
  const outcome = outcomeForScanExit(exit)
  yield* oplog.incrementCounter(SCAN_DURATION_COUNTER, duration, { op: 'scan', outcome })
})

/** How many settled files pass between a provider's parse progress ticks. */
const PROVIDER_TICK_EVERY = 10

/** Files a provider's parse has settled so far, whatever their verdict. */
const settledCount = (row: PerProviderPort): number => row.ported + row.unchanged + row.failed

/**
 * Runs the full watchtower pipeline (discovery, parse, classify, price) and
 * returns the scan's METADATA — the ledger is written by the `onDelta`
 * callback, so no `ProjectSummary[]` ever leaves the scan (ADRs 0002/0004).
 *
 * When `onDelta` is supplied, each settled session file is streamed to the
 * handler as a delta (the ledger port-in seam) while the parse runs; port-in
 * commits per file and overlaps the tail of parse. A `port-in` stage tick
 * marks the streaming window; the `aggregate` stage no longer exists.
 */
export const runScan = Effect.fnUntraced(function* (
  options: ScanOptions,
  onProgress?: (progress: ScanProgress) => void,
  onDelta?: DeltaHandler,
  providerServices: ProviderScanServices = {},
): Effect.fn.Return<
  ScanMetadata,
  ScanAbortedError | Error,
  HttpFetch | AppConfig | OperationalLog | FileSystem.FileSystem
> {
  // Wall-duration start via the Effect Clock so TestClock governs duration in
  // tests (mirrors `refreshFxRateWithRates` staleness + fetch-timeout Clock).
  // `Date.now`/`new Date` below stay for scanId/timestamps (wire, out of scope).
  const start = yield* Clock.currentTimeMillis

  return yield* Effect.gen(function* () {
    const scanId = `${Date.now()}-${Math.random().toString(36).slice(2, 8)}`
    const startedAt = new Date().toISOString()

    onProgress?.({ stage: 'pricing' })
    yield* loadPricingEffect()
    const pricing = providerServices.pricing ?? captureScanPricing((yield* AppConfig).paths)

    onProgress?.({ stage: 'parse' })
    if (onDelta) onProgress?.({ stage: 'port-in' })

    const perProvider = new Map<string, PerProviderPort>()
    const ensureProvider = (provider: string): PerProviderPort => {
      let row = perProvider.get(provider)
      if (!row) {
        row = { provider, ported: 0, unchanged: 0, failed: 0, unparsed: 0 }
        perProvider.set(provider, row)
      }
      return row
    }

    // Per-provider parse ticks feed the splash's live provider list: the first
    // settled file announces a provider, then every PROVIDER_TICK_EVERY files
    // advance its count — bounded IPC chatter even on a cold multi-thousand-file
    // hydration.
    const reportProvider = (row: PerProviderPort): void => {
      const processed = settledCount(row)
      if (processed === 1 || processed % PROVIDER_TICK_EVERY === 0) {
        onProgress?.({ stage: 'parse', provider: row.provider, processed })
      }
    }

    // Delta counting and ledger ingestion stay in the parser's fiber.
    const countingDelta: DeltaHandler | undefined = onDelta
      ? Effect.fnUntraced(function* (delta): Effect.fn.Return<void, Error> {
          const row = ensureProvider(delta.provider)
          if (delta.cachedFile.failed) {
            // failed files are counted but never forwarded: scan metadata knows
            // them, the ledger never ports a failed file
            row.failed++
            reportProvider(row)
            return
          }
          if (delta.verdict === 'unchanged') row.unchanged++
          else row.ported++
          yield* onDelta(delta, pricing)
          reportProvider(row)
        })
      : undefined

    // Extraction seam tally (ADR 0003): rows/blobs skipped because a declared
    // field failed its schema. Surfaced per-provider in scan metadata so provider
    // schema drift is visible, never fatal.
    const onUnparsed = (provider: string, count: number): void => {
      ensureProvider(provider).unparsed += count
    }

    // Cancellation is interruption of the fiber running this scan: the parser,
    // its provider adapters and the delta handler stop at their next Effect
    // operation, and native IO leaves settle before the interruption lands.
    yield* parseAllSessionsEffect(options.range, options.provider, countingDelta, onUnparsed, {
      ...providerServices,
      pricing,
    })

    const providerRows: PerProviderPort[] = [...perProvider.values()].sort((a, b) =>
      a.provider.localeCompare(b.provider),
    )
    let portedFiles = 0
    let unchangedFiles = 0
    let failedFiles = 0
    for (const row of providerRows) {
      portedFiles += row.ported
      unchangedFiles += row.unchanged
      failedFiles += row.failed
      // Settles the provider's splash row with its final file count.
      onProgress?.({ stage: 'port-in', provider: row.provider, processed: settledCount(row) })
    }

    onProgress?.({ stage: 'port-in', processed: portedFiles })
    return {
      scanId,
      startedAt,
      completedAt: new Date().toISOString(),
      portedFiles,
      unchangedFiles,
      failedFiles,
      perProvider: providerRows,
      aborted: false,
    }
  }).pipe(
    // Duration filing for every completion (success/abort/failure + interruption):
    // `onExit` replays the original exit unchanged after filing, so envelopes,
    // coalescing, and abort semantics stay byte-identical. Filing itself is
    // never-throw (`catchCause` swallows failure AND defect, mirroring the
    // fetch/probe slices) so forked scan fibers are never broken by logging.
    Effect.onExit(exit =>
      fileScanDuration(start, exit as Exit.Exit<unknown, unknown>).pipe(Effect.catchCause(() => Effect.void)),
    ),
  )
})

/** Operational-log record shape for a finished scan (#128): one `scan.finish`
 * totals record plus one `scan.provider` record per provider that has
 * unparsed or failed files. Providers with a clean run stay silent, so the
 * success path never chatters. Pure (unit-tested without a worker). */
export interface ScanSummaryRecord {
  logEvent: string
  level: 'info' | 'warn'
  fields: Record<string, string | number>
}

export function buildScanSummaryRecords(metadata: ScanMetadata): ScanSummaryRecord[] {
  const records: ScanSummaryRecord[] = []
  let unparsed = 0
  let failed = 0
  for (const row of metadata.perProvider ?? []) {
    unparsed += row.unparsed
    failed += row.failed
    if (row.unparsed > 0 || row.failed > 0) {
      records.push({
        logEvent: 'scan.provider',
        level: 'warn',
        fields: { provider: row.provider, unparsed: row.unparsed, failed: row.failed },
      })
    }
  }
  records.unshift({
    logEvent: 'scan.finish',
    level: 'info',
    fields: { op: 'scan', ported: metadata.portedFiles, unparsed, failed },
  })
  return records
}
