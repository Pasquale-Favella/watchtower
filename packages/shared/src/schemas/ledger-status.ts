import * as Schema from 'effect/Schema'

const writable = Schema.mutableKey

/** `corrupt`: not a readable SQLite file. `rebuild-failed`: a rebuild did not finish. */
export const ledgerDamageReasonSchema = Schema.Literals(['corrupt', 'rebuild-failed'])
export type LedgerDamageReason = Schema.Schema.Type<typeof ledgerDamageReasonSchema>

/**
 * Requests sent while `opening` wait. While `damaged` or `rebuilding`, ledger RPCs fail with
 * `LedgerUnavailable` and the rest of the app keeps working.
 */
export const ledgerStatusSchema = Schema.Union([
  Schema.Struct({ _tag: writable(Schema.Literal('opening')) }),
  Schema.Struct({ _tag: writable(Schema.Literal('ready')) }),
  Schema.Struct({
    _tag: writable(Schema.Literal('damaged')),
    filename: writable(Schema.String),
    reason: writable(ledgerDamageReasonSchema),
  }),
  Schema.Struct({ _tag: writable(Schema.Literal('rebuilding')), filename: writable(Schema.String) }),
])
export type LedgerStatus = Schema.Schema.Type<typeof ledgerStatusSchema>

export function isLedgerUnavailableStatus(
  status: LedgerStatus,
): status is Extract<LedgerStatus, { readonly _tag: 'damaged' | 'rebuilding' }> {
  return status._tag === 'damaged' || status._tag === 'rebuilding'
}

export const LEDGER_DAMAGED_MESSAGE = 'The usage ledger is damaged and cannot be opened.'
export const LEDGER_REBUILDING_MESSAGE = 'The usage ledger is being rebuilt from your session files.'

export class LedgerUnavailable extends Schema.TaggedError<LedgerUnavailable>()('LedgerUnavailable', {
  state: Schema.Literals(['damaged', 'rebuilding']),
  message: Schema.Literals([LEDGER_DAMAGED_MESSAGE, LEDGER_REBUILDING_MESSAGE]),
}) {
  static of(state: 'damaged' | 'rebuilding'): LedgerUnavailable {
    return new LedgerUnavailable({
      state,
      message: state === 'damaged' ? LEDGER_DAMAGED_MESSAGE : LEDGER_REBUILDING_MESSAGE,
    })
  }
}

/**
 * Data that exists only in the ledger file. Everything else is derived and comes back with a
 * rescan.
 */
export const ledgerOnlyDataSchema = Schema.Literals([
  'model-aliases',
  'price-overrides',
  'display-currency',
  'refresh-cadence',
  'skill-dismissals',
  'ledger-mcp-startup',
])
export type LedgerOnlyData = Schema.Schema.Type<typeof ledgerOnlyDataSchema>

export const LEDGER_ONLY_DATA: ReadonlyArray<LedgerOnlyData> = [
  'model-aliases',
  'price-overrides',
  'display-currency',
  'refresh-cadence',
  'skill-dismissals',
  'ledger-mcp-startup',
]

export const ledgerOnlyDataLabel: Record<LedgerOnlyData, string> = {
  'model-aliases': 'Model aliases',
  'price-overrides': 'Custom model prices',
  'display-currency': 'Display currency',
  'refresh-cadence': 'Refresh cadence',
  'skill-dismissals': 'Dismissed skill suggestions',
  'ledger-mcp-startup': 'Ledger MCP startup setting',
}

/**
 * `empty`: nothing was stored. `unreadable`: the damaged file could not be read for it. `failed`:
 * writing it to the new ledger failed.
 */
export const ledgerCarryOverOutcomeSchema = Schema.Literals(['carried', 'empty', 'unreadable', 'failed'])
export type LedgerCarryOverOutcome = Schema.Schema.Type<typeof ledgerCarryOverOutcomeSchema>

export const ledgerRebuildResultSchema = Schema.Struct({
  /** Its -wal and -shm files sit next to it with the same suffix. */
  backupFilename: writable(Schema.String),
  carryOver: writable(
    Schema.mutable(
      Schema.Array(
        Schema.Struct({ data: writable(ledgerOnlyDataSchema), outcome: writable(ledgerCarryOverOutcomeSchema) }),
      ),
    ),
  ),
})
export type LedgerRebuildResult = Schema.Schema.Type<typeof ledgerRebuildResultSchema>

export const LEDGER_REBUILD_WARNING =
  'Watchtower moves the damaged file aside, creates a new ledger and rescans your session files. Usage history comes back from the session files that still exist. These settings are stored only in the ledger and cannot be rebuilt from session files; Watchtower carries over what it can still read from the damaged file:'

export function describeLedgerRebuild(result: LedgerRebuildResult): string {
  const labels = (outcomes: ReadonlyArray<LedgerCarryOverOutcome>) =>
    result.carryOver.filter(item => outcomes.includes(item.outcome)).map(item => ledgerOnlyDataLabel[item.data])
  const carried = labels(['carried'])
  const lost = labels(['unreadable', 'failed'])
  return [
    `The damaged file was kept as ${result.backupFilename}.`,
    ...(carried.length > 0 ? [`Carried over: ${carried.join(', ')}.`] : []),
    ...(lost.length > 0 ? [`Could not carry over: ${lost.join(', ')}.`] : []),
  ].join(' ')
}
