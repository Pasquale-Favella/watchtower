import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'

import * as Effect from 'effect/Effect'
import * as Schema from 'effect/Schema'

import {
  isProviderDatabaseError,
  makeProviderSqlite,
  ProviderDatabaseError,
  tableIsReadable,
} from '../src/infrastructure/provider-adapters/provider-sqlite.js'
import { describe, expect, it } from './support/effect.js'

const sqlite = makeProviderSqlite('example')

/// A temp directory holding a database with a `sessions` table, removed with the test's scope.
const fixtureDatabase = Effect.acquireRelease(
  Effect.sync(() => {
    const dir = mkdtempSync(join(tmpdir(), 'watchtower-provider-sqlite-'))
    const path = join(dir, 'store.db')
    const db = new DatabaseSync(path)
    db.exec(`CREATE TABLE sessions (id TEXT, tokens INTEGER);
      INSERT INTO sessions VALUES ('a', 3), ('b', NULL), ('c', 7);`)
    db.close()
    return { dir, path }
  }),
  ({ dir }) => Effect.sync(() => rmSync(dir, { recursive: true, force: true })),
)

describe('ProviderSqlite', () => {
  it.effect('reads through withDatabase and closes the connection', () =>
    Effect.gen(function* () {
      const { path } = yield* fixtureDatabase
      const rows = yield* sqlite.withDatabase(path, db => db.query('SELECT id FROM sessions ORDER BY id'))
      expect(rows).toEqual([{ id: 'a' }, { id: 'b' }, { id: 'c' }])
    }),
  )

  it.effect('fails an open with the provider, the operation and the original cause', () =>
    Effect.gen(function* () {
      const { dir } = yield* fixtureDatabase
      const error = yield* Effect.flip(sqlite.open(join(dir, 'missing', 'store.db')))
      expect(error).toBeInstanceOf(ProviderDatabaseError)
      expect(error).toMatchObject({ _tag: 'ProviderDatabaseError', provider: 'example', operation: 'open' })
      expect(error.cause).toBeInstanceOf(Error)
      expect(error.message).toBe('example database open failed')
    }),
  )

  it.effect('derives the message from the attributes, never from the cause', () =>
    Effect.gen(function* () {
      const { path } = yield* fixtureDatabase
      const error = yield* Effect.flip(sqlite.withDatabase(path, db => db.query('SELECT secret FROM tokens')))
      expect(error).toMatchObject({ provider: 'example', operation: 'read' })
      expect(error.message).toBe('example database read failed')
      expect(error.message).not.toContain('tokens')
      expect(isProviderDatabaseError(error, 'read')).toBe(true)
      expect(isProviderDatabaseError(error, 'close')).toBe(false)
    }),
  )

  it.effect('keeps the SQLite result code of the cause', () =>
    Effect.sync(() => {
      const busy = Object.assign(new Error('database is locked'), { code: 'SQLITE_BUSY', errcode: 5 })
      const error = sqlite.error('read', busy)
      expect(error).toMatchObject({ code: 'SQLITE_BUSY', errcode: 5 })
      expect(error.cause).toBe(busy)
      expect(sqlite.error('close', 'not an error').cause).toBeInstanceOf(Error)
    }),
  )

  it.effect('closes an acquired connection with its scope, once', () =>
    Effect.gen(function* () {
      const { path } = yield* fixtureDatabase
      const owned = yield* Effect.scoped(sqlite.acquire(path))
      expect(owned.closed).toBe(true)
      yield* sqlite.closeOwned(owned)
    }),
  )

  it.effect('decodes rows with a schema and drops the ones that do not match', () =>
    Effect.gen(function* () {
      const { path } = yield* fixtureDatabase
      const owned = yield* sqlite.acquire(path)
      const readTokens = sqlite.rows(Schema.Struct({ id: Schema.String, tokens: Schema.Number }))
      const rows = yield* readTokens(owned.db, 'SELECT id, tokens FROM sessions WHERE id <> ? ORDER BY id', ['c'])
      expect(rows).toEqual([{ id: 'a', tokens: 3 }])
    }),
  )

  it.effect('probes tables', () =>
    Effect.gen(function* () {
      const { path } = yield* fixtureDatabase
      const owned = yield* sqlite.acquire(path)
      expect(yield* sqlite.hasTables(owned.db, ['SELECT 1 FROM sessions WHERE 0'])).toBe(true)
      expect(
        yield* sqlite.hasTables(owned.db, ['SELECT 1 FROM sessions WHERE 0', 'SELECT 1 FROM messages WHERE 0']),
      ).toBe(false)
      expect(tableIsReadable(owned.db, 'SELECT 1 AS one FROM sessions LIMIT 1')).toBe(true)
      expect(tableIsReadable(owned.db, 'SELECT 1 AS one FROM messages LIMIT 1')).toBe(false)
    }),
  )

  it.effect('rethrows a busy database from tableIsReadable', () =>
    Effect.sync(() => {
      const busy = Object.assign(new Error('database is locked'), { code: 'SQLITE_BUSY' })
      const db = {
        query: () => {
          throw busy
        },
        close: () => undefined,
      }
      expect(() => tableIsReadable(db, 'SELECT 1 AS one FROM sessions LIMIT 1')).toThrow(busy)
    }),
  )
})
