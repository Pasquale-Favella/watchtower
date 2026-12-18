import { type ExportResult, exportResultSchema } from '@watchtower/shared/schemas/export'
import type { ActiveCurrency } from '@watchtower/shared/schemas/fx'
import * as DateTime from 'effect/DateTime'
import * as Effect from 'effect/Effect'
import * as Schema from 'effect/Schema'
import type { SqlError } from 'effect/sql/SqlError'

import { buildCsvExportFilesFromRows, buildJsonExportFromRows } from '../../analytics/projections/export-calculation.js'
import { buildExportRows, calculateExportData } from '../../analytics/projections/export-rows-calculation.js'
import { activeFromCachedRate, isValidCurrencyCode, USD_CURRENCY } from '../../analytics/projections/fx-calculation.js'
import type { PricingCatalogue } from '../../domain/pricing/pricing-calculation.js'
import type { ProxyPathConfig } from '../../domain/sessions/proxy-paths.js'
import { exportFileErrorMessage, ExportFiles } from '../../ports/export-files.js'
import { LedgerExportReads } from '../../ports/ledger-export-reads.js'
import { PricingDiagnostics } from '../../ports/pricing-diagnostics.js'
import { LedgerConfig } from '../../ports/repository.js'

const decodeExportResult = Schema.decodeUnknownEffect(exportResultSchema)

export type ExportQueryInputs = {
  readonly kind: 'csv' | 'json'
  readonly outputPath: string
  readonly catalogue: PricingCatalogue
  readonly proxyPaths: ProxyPathConfig
}

const captureActiveCurrency = Effect.fnUntraced(function* (): Effect.fn.Return<
  ActiveCurrency,
  SqlError | Schema.SchemaError,
  LedgerConfig
> {
  const config = yield* LedgerConfig
  const storedCode = yield* config.getDisplayCurrency()
  const code = isValidCurrencyCode(storedCode) ? storedCode : 'USD'
  if (code === 'USD') return { ...USD_CURRENCY }
  const cached = yield* config.getCurrencyRate(code)
  return activeFromCachedRate(code, cached)
})

export const queryExport = Effect.fn('queryExport')(function* (
  input: ExportQueryInputs,
): Effect.fn.Return<
  ExportResult,
  SqlError | Schema.SchemaError,
  LedgerExportReads | LedgerConfig | PricingDiagnostics | ExportFiles
> {
  const generated = DateTime.toDateUtc(yield* DateTime.now).toISOString()
  const reads = yield* LedgerExportReads
  const data = yield* reads.getExportData()
  const calculation = calculateExportData(data, input.catalogue)
  const diagnostics = yield* PricingDiagnostics
  yield* diagnostics.reportUnpricedModels(calculation.unpricedModels)

  if (calculation.sessionCount === 0) {
    return yield* decodeExportResult({
      ok: false,
      error: 'no data to export yet — scan first',
    })
  }

  const currency = yield* captureActiveCurrency()
  const rows = buildExportRows(calculation.data, currency)
  const files = yield* ExportFiles
  const writing =
    input.kind === 'csv'
      ? files.writeCsvFolder(input.outputPath, buildCsvExportFilesFromRows(rows, currency, generated))
      : files.writeJsonFile(input.outputPath, buildJsonExportFromRows(rows, currency, generated))
  return yield* writing.pipe(
    Effect.map(path => ({ ok: true as const, path })),
    Effect.catchTag('ExportFileError', error =>
      Effect.succeed({ ok: false as const, error: exportFileErrorMessage(error) }),
    ),
    Effect.flatMap(result => decodeExportResult(result)),
  )
})
