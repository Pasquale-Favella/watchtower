import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'

import { afterAll, afterEach, describe, expect, it, vi } from 'vitest'

import type { AppPaths, ProviderOverrides } from '../src/config/environment.js'
import {
  createSqliteSessionParser,
  OPENCODE_FAMILY_1X,
  type SqliteProviderConfig,
} from '../src/provider-adapters/opencode-family-sqlite.js'
import { providerParserIterator } from './fixtures/provider-effects.js'
import { ambientAppPaths } from './support/app-config.js'

// A session whose messages are all non-user/assistant roles yields no calls, and the `session` table here has no
// `cost` or `tokens_*` columns for the totals fallback. Without both, the notice is unreachable. Each case needs its
// own session id and display name because the notice is memoized per name at module level.
const DIR = 'C:\\work\\watchtower'
const tempDirs: string[] = []

afterAll(() => {
  for (const dir of tempDirs) rmSync(dir, { recursive: true, force: true })
})

function pathsWith(overrides: ProviderOverrides): AppPaths {
  return { ...ambientAppPaths(), overrides }
}

function configFor(dbDir: string, displayName: string, providerName: string): SqliteProviderConfig {
  return {
    providerName,
    displayName,
    dbDir,
    dbFilePrefix: 'opencode',
    generations: [OPENCODE_FAMILY_1X],
  }
}

/** One `role: 'system'` message, no part rows, and no token columns on `session`. */
function zeroYieldFixture(sessionId: string): { dbDir: string; source: { path: string; project: string } } {
  const dbDir = mkdtempSync(join(tmpdir(), 'oc-verbose-'))
  tempDirs.push(dbDir)
  const dbPath = join(dbDir, 'opencode-verbose.db')
  const db = new DatabaseSync(dbPath)
  db.exec(
    'CREATE TABLE session (id TEXT, directory TEXT, title TEXT, time_created REAL, time_archived REAL, parent_id TEXT)',
  )
  db.exec('CREATE TABLE message (session_id TEXT, id TEXT, time_created REAL, data BLOB)')
  db.exec('CREATE TABLE part (session_id TEXT, message_id TEXT, id TEXT, data BLOB)')
  db.prepare('INSERT INTO session (id, directory, title, time_created) VALUES (?, ?, ?, ?)').run(
    sessionId,
    DIR,
    `title-${sessionId}`,
    1750000000,
  )
  db.prepare('INSERT INTO message (session_id, id, time_created, data) VALUES (?, ?, ?, ?)').run(
    sessionId,
    `${sessionId}-m0`,
    1750000000,
    JSON.stringify({ role: 'system' }),
  )
  db.close()
  return { dbDir, source: { path: `${dbPath}:${sessionId}`, project: DIR } }
}

/** Only the reader's own notice, so a stray write from elsewhere is not counted. */
function captureNotices(): { lines: () => string[] } {
  const spy = vi.spyOn(process.stderr, 'write').mockImplementation(() => true)
  return { lines: () => spy.mock.calls.map(call => String(call[0])).filter(line => line.includes('yielded 0 calls')) }
}

async function parse(
  source: { path: string; project: string },
  config: SqliteProviderConfig,
  paths?: AppPaths,
): Promise<void> {
  for await (const _ of providerParserIterator(
    createSqliteSessionParser({ ...source, provider: config.providerName }, new Set(), config, paths),
  )) {
    void _
  }
}

const verboseIsOn = process.env['WATCHTOWER_VERBOSE'] === '1'

describe('the sqlite reader verbose gate (WATCHTOWER_VERBOSE seam)', () => {
  afterEach(() => {
    vi.restoreAllMocks()
  })

  it('a threaded "1" opens the notice, with the session it is about', async () => {
    const sessionId = 'ses-verbose-threaded-on'
    const { dbDir, source } = zeroYieldFixture(sessionId)
    const config = configFor(dbDir, `Verbose On ${sessionId}`, 'verbose-on')
    const { lines } = captureNotices()

    await parse(source, config, pathsWith({ WATCHTOWER_VERBOSE: '1' }))

    expect(lines()).toEqual([
      `watchtower: ${config.displayName} session has 1 messages (0 unparseable, 1 non-user/assistant roles) ` +
        `but yielded 0 calls. Parts: 0.\n`,
    ])
  })

  it.each([['0'], ['true'], ['']])('a threaded %j leaves it shut (=== "1", not truthiness)', async raw => {
    const sessionId = `ses-verbose-threaded-${raw === '' ? 'empty' : raw}`
    const { dbDir, source } = zeroYieldFixture(sessionId)
    const config = configFor(dbDir, `Verbose Off ${raw} ${sessionId}`, 'verbose-off')
    const { lines } = captureNotices()

    await parse(source, config, pathsWith({ WATCHTOWER_VERBOSE: raw }))

    expect(lines()).toEqual([])
  })

  it('a record without the key is inert even where the ambient env has it set', async () => {
    // A threaded record replaces the overrides map, so the flag is `undefined` even on a machine that exports
    // `WATCHTOWER_VERBOSE=1`.
    const sessionId = 'ses-verbose-threaded-inert'
    const { dbDir, source } = zeroYieldFixture(sessionId)
    const config = configFor(dbDir, `Verbose Inert ${sessionId}`, 'verbose-inert')
    const { lines } = captureNotices()

    await parse(source, config, pathsWith({}))

    expect(lines()).toEqual([])
  })

  it('the unthreaded call still reads the ambient gate, and only "1" opens it', async () => {
    const sessionId = 'ses-verbose-unthreaded'
    const { dbDir, source } = zeroYieldFixture(sessionId)
    const config = configFor(dbDir, `Verbose Unthreaded ${sessionId}`, 'verbose-unthreaded')
    const { lines } = captureNotices()

    await parse(source, config)

    expect(lines().length).toBe(verboseIsOn ? 1 : 0)
    if (verboseIsOn) expect(lines()[0]).toContain('yielded 0 calls')
  })

  it('the notice is gated on yieldCount === 0: a session that yields a call stays quiet', async () => {
    const sessionId = 'ses-verbose-yields'
    const dbDir = mkdtempSync(join(tmpdir(), 'oc-verbose-'))
    tempDirs.push(dbDir)
    const dbPath = join(dbDir, 'opencode-verbose.db')
    const db = new DatabaseSync(dbPath)
    db.exec(
      'CREATE TABLE session (id TEXT, directory TEXT, title TEXT, time_created REAL, time_archived REAL, parent_id TEXT)',
    )
    db.exec('CREATE TABLE message (session_id TEXT, id TEXT, time_created REAL, data BLOB)')
    db.exec('CREATE TABLE part (session_id TEXT, message_id TEXT, id TEXT, data BLOB)')
    db.prepare('INSERT INTO session (id, directory, title, time_created) VALUES (?, ?, ?, ?)').run(
      sessionId,
      DIR,
      `title-${sessionId}`,
      1750000000,
    )
    db.prepare('INSERT INTO message (session_id, id, time_created, data) VALUES (?, ?, ?, ?)').run(
      sessionId,
      `${sessionId}-m0`,
      1750000000,
      JSON.stringify({ role: 'assistant', modelID: 'gpt-4o', tokens: { input: 10, output: 5 } }),
    )
    db.prepare('INSERT INTO part (session_id, message_id, id, data) VALUES (?, ?, ?, ?)').run(
      sessionId,
      `${sessionId}-m0`,
      `${sessionId}-p0`,
      JSON.stringify({ type: 'text', text: 'an answer' }),
    )
    db.close()

    const config = configFor(dbDir, `Verbose Yields ${sessionId}`, 'verbose-yields')
    const { lines } = captureNotices()
    const calls: string[] = []
    for await (const call of providerParserIterator(
      createSqliteSessionParser(
        { path: `${dbPath}:${sessionId}`, project: DIR, provider: 'verbose-yields' },
        new Set(),
        config,
        pathsWith({ WATCHTOWER_VERBOSE: '1' }),
      ),
    )) {
      calls.push(call.deduplicationKey)
    }

    expect(calls.length).toBeGreaterThan(0)
    expect(lines()).toEqual([])
  })
})
