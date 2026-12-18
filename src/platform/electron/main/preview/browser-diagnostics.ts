/** The page problems an agent reads after acting: console output and failed requests, newest last. */
export interface BrowserDiagnosticEntry {
  readonly seq: number
  readonly kind: 'console' | 'request'
  readonly level: 'debug' | 'info' | 'warning' | 'error'
  readonly text: string
  /** The script location of a console message, or the URL of a failed request. */
  readonly source?: string | undefined
  readonly timestamp: number
}

export interface BrowserDiagnosticsPage {
  readonly entries: readonly BrowserDiagnosticEntry[]
  /** The newest sequence number seen. Pass it back as `since` to read only what happens next. */
  readonly cursor: number
  /** Entries after `since` that this page leaves out: evicted from the buffer or beyond `limit`. */
  readonly omitted: number
}

export interface BrowserDiagnostics {
  readonly record: (entry: Omit<BrowserDiagnosticEntry, 'seq' | 'timestamp'>) => void
  readonly read: (since?: number, limit?: number) => BrowserDiagnosticsPage
}

export const BROWSER_DIAGNOSTICS_CAPACITY = 200
const MAX_TEXT = 800
const MAX_SOURCE = 500

/** A bounded ring per page. Sequence numbers keep counting after eviction, so a cursor never repeats an entry. */
export function createBrowserDiagnostics(
  capacity = BROWSER_DIAGNOSTICS_CAPACITY,
  now: () => number = Date.now,
): BrowserDiagnostics {
  const entries: BrowserDiagnosticEntry[] = []
  let last = 0
  return {
    record: entry => {
      last += 1
      entries.push({
        seq: last,
        kind: entry.kind,
        level: entry.level,
        text: entry.text.slice(0, MAX_TEXT),
        ...(entry.source ? { source: entry.source.slice(0, MAX_SOURCE) } : {}),
        timestamp: now(),
      })
      if (entries.length > capacity) entries.splice(0, entries.length - capacity)
    },
    read: (since = 0, limit = 50) => {
      const after = Math.max(0, Math.min(since, last))
      const newer = entries.filter(entry => entry.seq > after)
      const page = limit > 0 ? newer.slice(-limit) : []
      return { entries: page, cursor: last, omitted: last - after - page.length }
    },
  }
}
