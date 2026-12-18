import * as Schema from 'effect/Schema'

const writable = Schema.mutableKey

/** Why the usage ledger is damaged: its file is not a readable SQLite database, or a rebuild did not finish. */
export const ledgerDamageReasonSchema = Schema.Literals(['corrupt', 'rebuild-failed'])
export type LedgerDamageReason = Schema.Schema.Type<typeof ledgerDamageReasonSchema>

/**
 * The usage ledger's state as the renderer sees it. `opening` lasts until the db-worker owns the file; requests sent
 * meanwhile wait for it. While the ledger is `damaged` or `rebuilding`, ledger RPCs fail with `LedgerUnavailable`
 * and the rest of the app (Workspace, settings stored outside the ledger) works as usual.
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

/** True while ledger RPCs fail with `LedgerUnavailable`. */
export function isLedgerUnavailableStatus(
  status: LedgerStatus,
): status is Extract<LedgerStatus, { readonly _tag: 'damaged' | 'rebuilding' }> {
  return status._tag === 'damaged' || status._tag === 'rebuilding'
}

export const LEDGER_DAMAGED_MESSAGE = 'The usage ledger is damaged and cannot be opened.'
export const LEDGER_REBUILDING_MESSAGE = 'The usage ledger is being rebuilt from your session files.'

/** A ledger RPC was called while the ledger is damaged or being rebuilt. The message is fixed per state. */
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
 * What lives only in the ledger file and cannot be rebuilt from session files. Everything else in the ledger (calls,
 * turns, sessions, scan cursors, cached exchange rates) is derived and comes back with a rescan.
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
 * What a rebuild did with one kind of ledger-only data: carried over, nothing was stored, the damaged file could not
 * be read for it, or writing it to the new ledger failed.
 */
export const ledgerCarryOverOutcomeSchema = Schema.Literals(['carried', 'empty', 'unreadable', 'failed'])
export type LedgerCarryOverOutcome = Schema.Schema.Type<typeof ledgerCarryOverOutcomeSchema>

export const ledgerRebuildResultSchema = Schema.Struct({
  /** Where the damaged file was moved (its -wal and -shm files sit next to it with the same suffix). */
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

/** The confirmation shown before a rebuild. */
export const LEDGER_REBUILD_WARNING =
  'Watchtower moves the damaged file aside, creates a new ledger and rescans your session files. Usage history comes back from the session files that still exist. These settings are stored only in the ledger and cannot be rebuilt from session files; Watchtower carries over what it can still read from the damaged file:'

/** One sentence per part of a finished rebuild: where the damaged file went, and what was and was not carried over. */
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
