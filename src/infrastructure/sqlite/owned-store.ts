import * as Effect from 'effect/Effect'
import * as Predicate from 'effect/Predicate'
import * as Schema from 'effect/Schema'
import * as SqlClient from 'effect/sql/SqlClient'

/**
 * How long a statement on an owned store waits for another connection's lock before failing with SQLITE_BUSY. Five
 * seconds is the driver's default, stated here so it does not depend on the driver. A second connection is rare
 * (tests, a WAL checkpoint, maintenance) and lock holds are short, so a wait this long only covers contention, never
 * a hang. Waiting blocks the worker thread, not the UI.
 */
export const OWNED_STORE_BUSY_TIMEOUT_MS = 5000

/**
 * Connection settings for a database Watchtower owns (the ledger and the workspace store), applied once on the
 * connection before migrations run. The driver already enables WAL. `temp_store = MEMORY` keeps temporary tables
 * and sort spills off the temp directory; the stores' temporary data stays small (one temp table in the workspace
 * store, VACUUM only after the ledger is cleared). Changing it drops existing temporary tables, so it runs before any
 * is created. Never apply it to a provider's database: those connections are read-only and not ours to configure.
 */
export const configureOwnedStoreConnection = Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient
  yield* sql.unsafe(`PRAGMA busy_timeout = ${OWNED_STORE_BUSY_TIMEOUT_MS}`)
  yield* sql.unsafe('PRAGMA temp_store = MEMORY')
})

export const ownedStoreSchema = Schema.Literals(['ledger', 'workspace'])
export type OwnedStore = Schema.Schema.Type<typeof ownedStoreSchema>

const storeLabel: Record<OwnedStore, string> = { ledger: 'usage ledger', workspace: 'workspace' }

/**
 * An owned store's file is not a readable SQLite database (SQLITE_CORRUPT or SQLITE_NOTADB). The message names the
 * file and how to recover; it holds no SQL or row data.
 */
export class DamagedDatabase extends Schema.TaggedError<DamagedDatabase>()('DamagedDatabase', {
  store: ownedStoreSchema,
  filename: Schema.String,
  message: Schema.String,
}) {
  static forFile(store: OwnedStore, filename: string): DamagedDatabase {
    return new DamagedDatabase({
      store,
      filename,
      message:
        `The ${storeLabel[store]} database is damaged and cannot be opened: ${filename}. Quit Watchtower, move the ` +
        'file aside together with its -wal and -shm files (or restore them from a backup), then start Watchtower again.',
    })
  }
}

const SQLITE_CORRUPT = 11
const SQLITE_NOTADB = 26
const MAX_CAUSE_DEPTH = 4

// node:sqlite reports the extended result code as `errcode`; the primary code is its low byte. The driver wraps the
// native error in a SqlError reason, and the migrator may wrap that SqlError again.
function sqliteResultCode(error: unknown, depth = 0): number | undefined {
  if (depth > MAX_CAUSE_DEPTH) return undefined
  if (Predicate.hasProperty(error, 'errcode') && Predicate.isNumber(error.errcode)) return error.errcode & 0xff
  if (Predicate.hasProperty(error, 'reason')) {
    const code = sqliteResultCode(error.reason, depth + 1)
    if (code !== undefined) return code
  }
  return Predicate.hasProperty(error, 'cause') ? sqliteResultCode(error.cause, depth + 1) : undefined
}

/** True when a failure opening or migrating a store says its file is not a readable SQLite database. */
export function isDamagedDatabaseFailure(error: unknown): boolean {
  const code = sqliteResultCode(error)
  return code === SQLITE_CORRUPT || code === SQLITE_NOTADB
}

/** Replaces a damaged-file failure with `DamagedDatabase`; every other failure passes through unchanged. */
export const recogniseDamagedDatabase =
  (store: OwnedStore, filename: string) =>
  <E>(error: E): E | DamagedDatabase =>
    isDamagedDatabaseFailure(error) ? DamagedDatabase.forFile(store, filename) : error
