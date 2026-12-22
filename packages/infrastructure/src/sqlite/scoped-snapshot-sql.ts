import type { DateRange } from '@watchtower/core/domain/observations/types'
import { addHours, subHours } from 'date-fns'

const CANDIDATE_WINDOW_HOURS = 24

/**
 * The timestamp index only selects candidate sessions; their full rows are read afterwards to keep turn and spawn
 * context.
 */
export function candidateTimestampBounds(range: DateRange): [string, string] {
  return [
    subHours(range.start, CANDIDATE_WINDOW_HOURS).toISOString(),
    addHours(range.end, CANDIDATE_WINDOW_HOURS).toISOString(),
  ]
}

/**
 * Keep the predicate correlated on both identity columns: session ids are not unique across providers or source
 * files.
 */
export function selectScopedSessionRows(
  columns: readonly string[],
  table: 'ledger_session' | 'ledger_turn' | 'ledger_call',
): string {
  const projection = columns.map(column => `facts.${column}`).join(', ')
  return `
    WITH candidates AS MATERIALIZED (
      SELECT DISTINCT source_id, session_id
      FROM ledger_call
      WHERE timestamp >= ? AND timestamp <= ?
    )
    SELECT ${projection}, facts.rowid AS __rowid
    FROM candidates CROSS JOIN ${table} AS facts
    WHERE candidates.source_id = facts.source_id
      AND candidates.session_id = facts.session_id
  `
}
