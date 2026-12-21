import * as NodeFileSystem from '@effect/platform-node/NodeFileSystem'
import * as NodePath from '@effect/platform-node/NodePath'
import * as Sqlite from '@effect/sql-sqlite-node'
import { WorkspaceStore } from '@watchtower/core/ports/workspace-store'
import { openEngineRuntime } from '@watchtower/infrastructure/runtime/engine-runtime'
import { initializeLedger } from '@watchtower/infrastructure/sqlite/ledger-initialization'
import {
  DamagedDatabase,
  isDamagedDatabaseFailure,
  OWNED_STORE_BUSY_TIMEOUT_MS,
} from '@watchtower/infrastructure/sqlite/owned-store'
import {
  WorkspaceStoreFromSqlClient,
  WorkspaceStoreLive,
} from '@watchtower/infrastructure/sqlite/workspace/workspace-store'
import { describe, expect, it } from '@watchtower/test-support/effect'
import * as Effect from 'effect/Effect'
import * as FileSystem from 'effect/FileSystem'
import * as Layer from 'effect/Layer'
import * as Path from 'effect/Path'
import * as SqlClient from 'effect/sql/SqlClient'
import * as SqlError from 'effect/sql/SqlError'

import { workerRpcError } from '@/platform/electron/workers/rpc-errors.js'

const platform = Layer.mergeAll(NodeFileSystem.layer, NodePath.layer)

const tempFile = (name: string) =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem
    const path = yield* Path.Path
    const directory = yield* fs.makeTempDirectoryScoped({ prefix: 'watchtower-owned-store-' })
    return path.join(directory, name)
  })

const readPragmas = Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient
  const pragma = (name: string) =>
    sql.unsafe<Record<string, unknown>>(`PRAGMA ${name}`).pipe(Effect.map(rows => rows[0]))
  return {
    busyTimeout: yield* pragma('busy_timeout'),
    tempStore: yield* pragma('temp_store'),
    journalMode: yield* pragma('journal_mode'),
    synchronous: yield* pragma('synchronous'),
    foreignKeys: yield* pragma('foreign_keys'),
  }
})

// Not SQLite's 16-byte header, so every read of the file fails with SQLITE_NOTADB.
const garbage = 'this is not a sqlite database\n'.repeat(256)

const nativeFailure = (errcode: number) =>
  new SqlError.SqlError({
    reason: new SqlError.UnknownError({ cause: Object.assign(new Error('native detail'), { errcode }) }),
  })

describe('owned store connections', () => {
  it.effect('opens the ledger with WAL, a 5 s busy timeout and in-memory temp storage', () =>
    Effect.gen(function* () {
      const filename = yield* tempFile('ledger.db')
      const pragmas = yield* Effect.gen(function* () {
        yield* initializeLedger
        return yield* readPragmas
      }).pipe(Effect.provide(Sqlite.SqliteClient.layer({ filename })))

      expect(OWNED_STORE_BUSY_TIMEOUT_MS).toBe(5000)
      expect(pragmas).toEqual({
        busyTimeout: { timeout: 5000 },
        tempStore: { temp_store: 2 },
        journalMode: { journal_mode: 'wal' },
        // Unchanged driver defaults: node:sqlite enables foreign keys, SQLite defaults to FULL sync.
        synchronous: { synchronous: 2 },
        foreignKeys: { foreign_keys: 1 },
      })
    }).pipe(Effect.provide(platform)),
  )

  it.effect('opens the workspace store with the same settings and keeps its temporary table', () =>
    Effect.gen(function* () {
      const filename = yield* tempFile('workspace.db')
      const result = yield* Effect.gen(function* () {
        yield* WorkspaceStore
        const sql = yield* SqlClient.SqlClient
        return {
          pragmas: yield* readPragmas,
          temporary: yield* sql.unsafe("SELECT name FROM sqlite_temp_master WHERE type = 'table'"),
        }
      }).pipe(
        Effect.provide(
          WorkspaceStoreFromSqlClient.pipe(
            Layer.provideMerge(Layer.mergeAll(Sqlite.SqliteClient.layer({ filename }), platform)),
          ),
        ),
      )

      expect(result.pragmas).toEqual({
        busyTimeout: { timeout: 5000 },
        tempStore: { temp_store: 2 },
        journalMode: { journal_mode: 'wal' },
        synchronous: { synchronous: 2 },
        foreignKeys: { foreign_keys: 1 },
      })
      expect(result.temporary).toEqual([{ name: 'workspace_git_initialization' }])
    }).pipe(Effect.provide(platform)),
  )
})

describe('damaged owned store files', () => {
  it.effect('recognises corrupt and not-a-database result codes, extended codes included', () =>
    Effect.sync(() => {
      expect(isDamagedDatabaseFailure(nativeFailure(26))).toBe(true)
      expect(isDamagedDatabaseFailure(nativeFailure(11))).toBe(true)
      // SQLITE_CORRUPT_INDEX: the primary code is the low byte.
      expect(isDamagedDatabaseFailure(nativeFailure(779))).toBe(true)
      expect(isDamagedDatabaseFailure(nativeFailure(5))).toBe(false)
      expect(isDamagedDatabaseFailure(nativeFailure(14))).toBe(false)
      expect(isDamagedDatabaseFailure(new Error('not sqlite'))).toBe(false)
    }),
  )

  it.effect('fails the ledger open with DamagedDatabase naming the file and leaves the file untouched', () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem
      const filename = yield* tempFile('ledger.db')
      yield* fs.writeFileString(filename, garbage)

      const error = yield* Effect.try({ try: () => openEngineRuntime(filename), catch: error => error }).pipe(
        Effect.flip,
      )

      expect(error).toBeInstanceOf(DamagedDatabase)
      expect(error).toMatchObject({ _tag: 'DamagedDatabase', store: 'ledger', filename })
      expect((error as DamagedDatabase).message).toContain(filename)
      expect(workerRpcError(error, 'initialization-failed')).toMatchObject({
        code: 'database-damaged',
        message: 'The database worker operation failed.',
      })
      expect(yield* fs.readFileString(filename)).toBe(garbage)
    }).pipe(Effect.provide(platform)),
  )

  it.effect('fails the workspace store open with DamagedDatabase naming the file', () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem
      const filename = yield* tempFile('workspace.db')
      yield* fs.writeFileString(filename, garbage)

      const error = yield* Layer.build(WorkspaceStoreLive({ filename })).pipe(Effect.flip)

      expect(error).toBeInstanceOf(DamagedDatabase)
      expect(error).toMatchObject({ _tag: 'DamagedDatabase', store: 'workspace', filename })
      expect(yield* fs.readFileString(filename)).toBe(garbage)
    }).pipe(Effect.provide(platform)),
  )
})
