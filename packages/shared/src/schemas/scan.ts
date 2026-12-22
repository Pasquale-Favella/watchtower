import * as Schema from 'effect/Schema'

import { fileVerdictSchema } from './port.js'
import { cachedFileSchema } from './session-cache.js'

const writable = Schema.mutableKey
const mutableArray = <S extends Schema.ConstraintDecoder<unknown>>(schema: S) => Schema.mutable(Schema.Array(schema))
const finiteNumber = Schema.Finite

export const scanOptionsSchema = Schema.Struct({
  range: writable(
    Schema.Struct({
      start: writable(Schema.Date),
      end: writable(Schema.Date),
    }),
  ),
  provider: writable(Schema.optional(Schema.String)),
})
export type ScanOptions = Schema.Schema.Type<typeof scanOptionsSchema>

export const scanStageSchema = Schema.Literals(['pricing', 'parse', 'port-in'])
export type ScanStage = Schema.Schema.Type<typeof scanStageSchema>

export const SCAN_STAGE_ORDER: Record<ScanStage, number> = { pricing: 0, parse: 1, 'port-in': 2 }

export const scanProgressSchema = Schema.Struct({
  stage: writable(scanStageSchema),
  provider: writable(Schema.optional(Schema.String)),
  processed: writable(Schema.optional(finiteNumber)),
  total: writable(Schema.optional(finiteNumber)),
})
export type ScanProgress = Schema.Schema.Type<typeof scanProgressSchema>

export const perProviderPortSchema = Schema.Struct({
  provider: writable(Schema.String),
  /** Files with new, appended or modified content. */
  ported: writable(finiteNumber),
  unchanged: writable(finiteNumber),
  /** Files that failed to parse; their delta is not forwarded. */
  failed: writable(finiteNumber),
  /** Rows skipped because a declared field failed its schema: a sign of provider format drift. */
  unparsed: writable(finiteNumber),
})
export type PerProviderPort = Schema.Schema.Type<typeof perProviderPortSchema>

export const scanMetadataSchema = Schema.Struct({
  scanId: writable(Schema.String),
  startedAt: writable(Schema.String),
  completedAt: writable(Schema.String),
  /** Files with new, appended or modified content. */
  portedFiles: writable(finiteNumber),
  unchangedFiles: writable(finiteNumber),
  /** Files that failed to parse; their delta is not forwarded. */
  failedFiles: writable(finiteNumber),
  perProvider: writable(mutableArray(perProviderPortSchema)),
  aborted: writable(Schema.Boolean),
})
export type ScanMetadata = Schema.Schema.Type<typeof scanMetadataSchema>

/** Re-exported so the parse pipeline never imports the store. */
export const scanDeltaVerdictSchema = fileVerdictSchema
export type ScanDeltaVerdict = Schema.Schema.Type<typeof scanDeltaVerdictSchema>

export const scanDeltaSchema = Schema.Struct({
  provider: writable(Schema.String),
  envFingerprint: writable(Schema.String),
  filePath: writable(Schema.String),
  verdict: writable(scanDeltaVerdictSchema),
  cachedFile: writable(cachedFileSchema),
  durable: writable(Schema.optional(Schema.Boolean)),
  project: writable(Schema.optional(Schema.String)),
  workingDirectory: writable(Schema.optional(Schema.String)),
})
export type ScanDelta = Schema.Schema.Type<typeof scanDeltaSchema>
