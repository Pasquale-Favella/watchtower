import { join } from 'node:path'

import { afterEach, describe, expect, it, vi } from 'vitest'

import type { AppPaths, ProviderOverrides } from '../src/config/environment.js'
import { takeQueuedLogRecords } from '../src/ingestion/file-errors.js'
import { readSessionFileSync } from '../src/ingestion/fs-utils.js'
import { emitScanProgress, PROGRESS_LINE_PREFIX, type ScanProgressEvent } from '../src/ingestion/parser.js'
import { renderTable, type SessionRow } from '../src/ingestion/sessions-report.js'
import { calculateCost } from '../src/pricing/models.js'
import { ambientAppPaths } from './support/app-config.js'

function pathsWith(overrides: ProviderOverrides): AppPaths {
  return { ...ambientAppPaths(), overrides }
}

const tickEvent: ScanProgressEvent = { kind: 'tick', provider: 'codex', done: 1, total: 2 }
const progressIsOn = process.env['WATCHTOWER_PROGRESS'] === '1'

function captureStderr() {
  const spy = vi.spyOn(process.stderr, 'write').mockImplementation(() => true)
  return { spy, lines: () => spy.mock.calls.map(call => String(call[0])) }
}

describe('emitScanProgress (WATCHTOWER_PROGRESS seam)', () => {
  afterEach(() => {
    vi.restoreAllMocks()
  })

  it('a threaded flag turns the emitter on: one sentinel line per event', () => {
    const { spy, lines } = captureStderr()
    emitScanProgress(tickEvent, pathsWith({ WATCHTOWER_PROGRESS: '1' }))
    expect(lines()).toEqual([`${PROGRESS_LINE_PREFIX}${JSON.stringify(tickEvent)}\n`])
    spy.mockRestore()
  })

  it('a threaded value other than "1" stays off (the comparison is strict)', () => {
    const { spy, lines } = captureStderr()
    // Only '1' enables it, not truthiness.
    emitScanProgress(tickEvent, pathsWith({ WATCHTOWER_PROGRESS: 'true' }))
    emitScanProgress(tickEvent, pathsWith({ WATCHTOWER_PROGRESS: '' }))
    expect(lines()).toEqual([])
    spy.mockRestore()
  })

  it('a record without the key behaves exactly like the ambient record', () => {
    const { spy, lines } = captureStderr()
    emitScanProgress(tickEvent, pathsWith({}))
    emitScanProgress(tickEvent, ambientAppPaths())
    expect(lines().length).toBe(progressIsOn ? 2 : 0)
    spy.mockRestore()
  })

  it('the ambient record still reads the ambient gate (and only "1" opens it)', () => {
    const { spy, lines } = captureStderr()
    emitScanProgress(tickEvent, ambientAppPaths())
    expect(lines().length).toBe(progressIsOn ? 1 : 0)
    if (progressIsOn) expect(lines()[0]).toContain(PROGRESS_LINE_PREFIX)
    spy.mockRestore()
  })
})

function unpriced(model: string): string[] {
  return takeQueuedLogRecords()
    .filter(record => record.logEvent === 'pricing.unpriced')
    .map(record => record.fields.model ?? '')
    .filter(name => name === model)
}

describe('calculateCost (WATCHTOWER_VERBOSE seam, unknown-model warning)', () => {
  const verboseIsOn = process.env['WATCHTOWER_VERBOSE'] === '1'

  it('the ambient record keeps the ambient gate: the warning is opt-in', () => {
    takeQueuedLogRecords()
    // Neither priced nor local (no ':' tag, no quant suffix).
    expect(calculateCost('zzz-unpriced-ambient', 1_000, 1_000, 0, 0, 0, 'standard', 0, ambientAppPaths())).toBe(0)
    expect(unpriced('zzz-unpriced-ambient').length).toBe(verboseIsOn ? 1 : 0)
  })

  it('a call with no record queues no unpriced notice (no AppConfig, no verbose gate)', () => {
    takeQueuedLogRecords()
    expect(calculateCost('zzz-unpriced-no-record', 1_000, 1_000, 0, 0, 0)).toBe(0)
    expect(unpriced('zzz-unpriced-no-record')).toHaveLength(0)
  })

  it('a threaded flag queues the unpriced record the warning is built from', () => {
    // Model names must be unique per case: `models.ts` memoizes each name it has warned about in a module-global
    // set, so a repeated name never queues twice.
    takeQueuedLogRecords()
    const cost = calculateCost('zzz-unpriced-threaded', 1_000, 1_000, 0, 0, 0, 'standard', 0, {
      ...ambientAppPaths(),
    })
    expect(cost).toBe(0)
    takeQueuedLogRecords()

    const flagged = 'zzz-unpriced-threaded-flagged'
    expect(calculateCost(flagged, 1_000, 1_000, 0, 0, 0, 'standard', 0, pathsWith({ WATCHTOWER_VERBOSE: '1' }))).toBe(0)
    expect(unpriced(flagged)).toHaveLength(1)
  })

  it('a threaded value other than "1" stays quiet (=== "1", not truthiness)', () => {
    takeQueuedLogRecords()
    calculateCost('zzz-unpriced-true', 1_000, 1_000, 0, 0, 0, 'standard', 0, pathsWith({ WATCHTOWER_VERBOSE: 'true' }))
    expect(unpriced('zzz-unpriced-true')).toHaveLength(0)
    takeQueuedLogRecords()
    calculateCost('zzz-unpriced-empty', 1_000, 1_000, 0, 0, 0, 'standard', 0, pathsWith({ WATCHTOWER_VERBOSE: '' }))
    expect(unpriced('zzz-unpriced-empty')).toHaveLength(0)
  })

  it('a record without the key is quiet even when the ambient env has it set', () => {
    // A threaded record replaces the overrides map, so the flag is `undefined` even on a machine that exports
    // `WATCHTOWER_VERBOSE=1`.
    takeQueuedLogRecords()
    calculateCost('zzz-unpriced-inert', 1_000, 1_000, 0, 0, 0, 'standard', 0, pathsWith({}))
    expect(unpriced('zzz-unpriced-inert')).toHaveLength(0)
  })

  it('a priced model is unaffected: the flag only gates a warning', () => {
    // `gpt-4o-mini` ships in the bundled snapshot, so the verbose gate is never reached.
    const priced = calculateCost(
      'gpt-4o-mini',
      1_000_000,
      0,
      0,
      0,
      0,
      'standard',
      0,
      pathsWith({ WATCHTOWER_VERBOSE: '1' }),
    )
    expect(priced).toBeGreaterThan(0)
    expect(priced).toBe(calculateCost('gpt-4o-mini', 1_000_000, 0, 0, 0, 0))
  })
})

/** A path that cannot exist: the `statSync` failure is what routes through `verbose()`. */
function missingSessionPath(): string {
  return join(process.env['TEMP'] ?? process.env['TMPDIR'] ?? '.', 'tr-fs-utils-absent', 'missing.jsonl')
}

describe('readSessionFileSync (WATCHTOWER_VERBOSE gate on the warn path)', () => {
  afterEach(() => {
    vi.restoreAllMocks()
  })

  it('a missing file warns nothing unless the ambient flag is exactly "1"', () => {
    const { spy, lines } = captureStderr()
    expect(readSessionFileSync(missingSessionPath(), ambientAppPaths())).toBeNull()
    expect(lines().length).toBe(process.env['WATCHTOWER_VERBOSE'] === '1' ? 1 : 0)
    spy.mockRestore()
  })
})

function sessionRows(): SessionRow[] {
  return [
    {
      sessionId: 'ses-1',
      title: 'a first session with a reasonably long title',
      project: '/Users/dev/Projects/acme/watchtower',
      provider: 'claude',
      models: ['anthropic/claude-sonnet-4-5'],
      cost: 1.2345,
      savingsUSD: 0,
      calls: 12,
      turns: 4,
      inputTokens: 1000,
      outputTokens: 500,
      cacheReadTokens: 0,
      cacheWriteTokens: 0,
      startedAt: '2026-07-01T09:00:00.000Z',
      endedAt: '2026-07-01T10:00:00.000Z',
      durationMs: 3_600_000,
    },
    {
      sessionId: 'ses-2',
      title: '',
      project: '/Users/dev/Projects/other/repo',
      provider: 'codex',
      models: ['gpt-5.5'],
      cost: 0.5,
      savingsUSD: 0.25,
      calls: 3,
      turns: 1,
      inputTokens: 10,
      outputTokens: 20,
      cacheReadTokens: 0,
      cacheWriteTokens: 0,
      startedAt: '2026-07-02T09:00:00.000Z',
      endedAt: '2026-07-02T09:05:00.000Z',
      durationMs: 300_000,
    },
  ]
}

/** COLUMNS is read only when the stream reports no width, so a TTY width must be stubbed away. */
function withoutStdoutColumns<T>(fn: () => T): T {
  const descriptor = Object.getOwnPropertyDescriptor(process.stdout, 'columns')
  Object.defineProperty(process.stdout, 'columns', { value: undefined, configurable: true, writable: true })
  try {
    return fn()
  } finally {
    if (descriptor) Object.defineProperty(process.stdout, 'columns', descriptor)
    else Reflect.deleteProperty(process.stdout, 'columns')
  }
}

describe('renderTable (COLUMNS seam, defaultTerminalWidth)', () => {
  const rows = sessionRows()

  it('a threaded COLUMNS value sizes the table exactly like the explicit width', () => {
    const narrow = withoutStdoutColumns(() => renderTable(rows, {}, pathsWith({ COLUMNS: '62' })))
    const wide = withoutStdoutColumns(() => renderTable(rows, {}, pathsWith({ COLUMNS: '200' })))
    expect(narrow).toBe(withoutStdoutColumns(() => renderTable(rows, { terminalWidth: 62 }, ambientAppPaths())))
    expect(wide).toBe(withoutStdoutColumns(() => renderTable(rows, { terminalWidth: 200 }, ambientAppPaths())))
    expect(narrow).not.toBe(wide)
  })

  it('unparseable, zero and empty values keep the 120 default (parseInt/NaN chain)', () => {
    for (const raw of ['0', 'abc', '', '-5']) {
      const rendered = withoutStdoutColumns(() => renderTable(rows, {}, pathsWith({ COLUMNS: raw })))
      expect(rendered).toBe(withoutStdoutColumns(() => renderTable(rows, { terminalWidth: 120 }, ambientAppPaths())))
    }
  })

  it('the explicit terminalWidth option still wins over the threaded value', () => {
    const rendered = withoutStdoutColumns(() => renderTable(rows, { terminalWidth: 100 }, pathsWith({ COLUMNS: '62' })))
    expect(rendered).toBe(withoutStdoutColumns(() => renderTable(rows, { terminalWidth: 100 }, ambientAppPaths())))
  })

  it('a record without the key is inert: same table as the ambient record', () => {
    const withRecord = withoutStdoutColumns(() => renderTable(rows, {}, pathsWith({})))
    const unthreaded = withoutStdoutColumns(() => renderTable(rows, {}, ambientAppPaths()))
    expect(withRecord).toBe(unthreaded)
  })

  it('the ambient record resolves exactly what the ambient COLUMNS read resolved', () => {
    // `process.stdout.columns` wins when the stream reports a width.
    const cols = process.stdout.columns
    const expectedWidth =
      typeof cols === 'number' && cols > 0
        ? cols
        : (() => {
            const raw = process.env['COLUMNS']
            const fromEnv = raw ? Number.parseInt(raw, 10) : NaN
            return Number.isFinite(fromEnv) && fromEnv > 0 ? fromEnv : 120
          })()
    const expected = withoutStdoutColumns(() => renderTable(rows, { terminalWidth: expectedWidth }, ambientAppPaths()))
    const ambientWidth = process.stdout.columns
    if (typeof ambientWidth === 'number' && ambientWidth > 0) {
      // The stub cannot override a real stream width, so compare against it.
      expect(withoutStdoutColumns(() => renderTable(rows, {}, ambientAppPaths()))).toBe(
        renderTable(rows, {}, ambientAppPaths()),
      )
    } else {
      expect(withoutStdoutColumns(() => renderTable(rows, {}, ambientAppPaths()))).toBe(expected)
    }
  })
})
