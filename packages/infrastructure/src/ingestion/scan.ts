import { ScanAbortedError } from '@watchtower/core/ingestion/reconciliation/scan-control'
import type { PerProviderPort, ScanMetadata, ScanOptions, ScanProgress } from '@watchtower/shared/schemas/scan'
import * as Cause from 'effect/Cause'
import * as Clock from 'effect/Clock'
import * as Effect from 'effect/Effect'
import * as Exit from 'effect/Exit'
import * as FileSystem from 'effect/FileSystem'

import { AppConfig } from '../config/app-config.js'
import { OperationalLog, SCAN_DURATION_COUNTER } from '../logging/operational-log.js'
import { captureScanPricing, loadPricingEffect } from '../pricing/models.js'
import type { ProviderScanServices } from '../provider-adapters/types.js'
import { HttpFetch } from './fetch-utils.js'
import type { DeltaHandler } from './parser.js'
import { parseAllSessionsEffect } from './parser.js'

export { ScanAbortedError } from '@watchtower/core/ingestion/reconciliation/scan-control'
export type {
  PerProviderPort,
  ScanMetadata,
  ScanOptions,
  ScanProgress,
  ScanStage,
} from '@watchtower/shared/schemas/scan'

type ScanDurationOutcome = 'success' | 'aborted' | 'failed'

function isScanAbortedError(err: unknown): boolean {
  if (err instanceof ScanAbortedError) return true
  return typeof err === 'object' && err !== null && (err as { _tag?: unknown })._tag === 'ScanAbortedError'
}

function outcomeForScanExit(exit: Exit.Exit<unknown, unknown>): ScanDurationOutcome {
  if (Exit.isSuccess(exit)) return 'success'
  const cause = exit.cause as Cause.Cause<unknown>
  if (Cause.hasInterrupts(cause)) return 'aborted'
  for (const reason of cause.reasons) {
    if (reason._tag === 'Fail' && isScanAbortedError((reason as { error: unknown }).error)) return 'aborted'
  }
  return 'failed'
}

/** Records outcome labels only, never payloads or paths. */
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

const PROVIDER_TICK_EVERY = 10

const settledCount = (row: PerProviderPort): number => row.ported + row.unchanged + row.failed

/**
 * `onDelta` receives each settled file while parsing continues; it is the only way scan data reaches the ledger
 * (ADR 0002, ADR 0004).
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

    // Throttled to bound IPC traffic on a cold scan of thousands of files.
    const reportProvider = (row: PerProviderPort): void => {
      const processed = settledCount(row)
      if (processed === 1 || processed % PROVIDER_TICK_EVERY === 0) {
        onProgress?.({ stage: 'parse', provider: row.provider, processed })
      }
    }

    const countingDelta: DeltaHandler | undefined = onDelta
      ? Effect.fnUntraced(function* (delta): Effect.fn.Return<void, Error> {
          const row = ensureProvider(delta.provider)
          if (delta.cachedFile.failed) {
            // Counted, but a failed file must never reach the ledger.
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

    // Rows whose declared fields failed their schema: makes provider drift visible without failing the scan (ADR
    // 0003).
    const onUnparsed = (provider: string, count: number): void => {
      ensureProvider(provider).unparsed += count
    }

    // Cancelled by interrupting this fiber; pending native IO settles first.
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
    // Replays the original exit; a logging failure must never break the scan.
    Effect.onExit(exit =>
      fileScanDuration(start, exit as Exit.Exit<unknown, unknown>).pipe(Effect.catchCause(() => Effect.void)),
    ),
  )
})

/** Clean providers get no record, so a successful scan logs only its totals. */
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
