import * as Schema from 'effect/Schema'

import {
  type LedgerMcpConnection,
  ledgerMcpConnectionSchema,
  type LedgerMcpStatus,
  ledgerMcpStatusSchema,
} from './ledger-mcp.js'
import { scanMetadataSchema, scanProgressSchema } from './scan.js'

const writable = Schema.mutableKey
const mutableArray = <S extends Schema.ConstraintDecoder<unknown>>(schema: S) => Schema.mutable(Schema.Array(schema))
const finiteNumber = Schema.Finite

export { ledgerMcpConnectionSchema, ledgerMcpStatusSchema }
export type { LedgerMcpConnection, LedgerMcpStatus }

export const scanProgressMessageSchema = scanProgressSchema
export type ScanProgressMessage = Schema.Schema.Type<typeof scanProgressMessageSchema>

/** A scan already running is not a failure. */
export const scanResultSchema = Schema.Struct({
  ok: writable(Schema.Boolean),
  aborted: writable(Schema.optional(Schema.Boolean)),
  alreadyRunning: writable(Schema.optional(Schema.Boolean)),
  error: writable(Schema.optional(Schema.String)),
})
export type ScanResult = Schema.Schema.Type<typeof scanResultSchema>

/** `scanned` is false when the ledger has no rows at all. */
export const scanStatusSchema = Schema.Struct({
  scanned: writable(Schema.Boolean),
  metadata: writable(Schema.optional(scanMetadataSchema)),
})
export type ScanStatus = Schema.Schema.Type<typeof scanStatusSchema>

export const settingsInfoSchema = Schema.Struct({
  dataDir: writable(Schema.String),
  dbSize: writable(finiteNumber),
  dataDirSize: writable(finiteNumber),
  cacheDir: writable(Schema.String),
  cacheSize: writable(finiteNumber),
  /** Absent when unresolvable; the settings pane then hides the row. */
  claudeConfigDirs: writable(Schema.optional(mutableArray(Schema.String))),
})
export type SettingsInfo = Schema.Schema.Type<typeof settingsInfoSchema>

export const pricingRefreshResultSchema = Schema.Struct({
  ok: writable(Schema.Boolean),
  error: writable(Schema.optional(Schema.String)),
})
export type PricingRefreshResult = Schema.Schema.Type<typeof pricingRefreshResultSchema>

export const storeChangedMessageSchema = scanMetadataSchema
export type StoreChangedMessage = Schema.Schema.Type<typeof storeChangedMessageSchema>

const noticeLabelSchema = Schema.Trim.pipe(Schema.check(Schema.isMinLength(1), Schema.isMaxLength(80)))
const noticeLocationSchema = Schema.Trim.pipe(Schema.check(Schema.isMinLength(1), Schema.isMaxLength(120)))

/**
 * Names the channel and the failing field path only, never payload contents. Capped so a hostile
 * shape cannot flood the log.
 */
export const rendererNoticeSchema = Schema.Struct({
  label: writable(noticeLabelSchema),
  location: writable(noticeLocationSchema),
})
export type RendererNotice = Schema.Schema.Type<typeof rendererNoticeSchema>
