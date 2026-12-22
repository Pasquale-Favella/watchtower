import { damagedDatabaseMessage, type OwnedStore, ownedStoreSchema } from '@watchtower/shared/schemas/damaged-database'
import * as Effect from 'effect/Effect'
import * as Predicate from 'effect/Predicate'
import * as Schema from 'effect/Schema'
import * as SqlClient from 'effect/sql/SqlClient'

/**
 * Milliseconds a statement waits for another connection's lock before SQLITE_BUSY. Equal to the driver's default,
 * stated so it does not depend on the driver. Waiting blocks the worker thread, not the UI.
 */
export const OWNED_STORE_BUSY_TIMEOUT_MS = 5000

/**
 * Runs before migrations: changing `temp_store` drops existing temporary tables. Never apply it to a provider's
 * database, which is read-only and not ours to configure.
 */
export const configureOwnedStoreConnection = Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient
  yield* sql.unsafe(`PRAGMA busy_timeout = ${OWNED_STORE_BUSY_TIMEOUT_MS}`)
  yield* sql.unsafe('PRAGMA temp_store = MEMORY')
})

/** SQLITE_CORRUPT or SQLITE_NOTADB. The message holds no SQL or row data. */
export class DamagedDatabase extends Schema.TaggedError<DamagedDatabase>()('DamagedDatabase', {
  store: ownedStoreSchema,
  filename: Schema.String,
  message: Schema.String,
}) {
  static forFile(store: OwnedStore, filename: string): DamagedDatabase {
    return new DamagedDatabase({ store, filename, message: damagedDatabaseMessage({ store, filename }) })
  }
}

const SQLITE_CORRUPT = 11
const SQLITE_NOTADB = 26
const MAX_CAUSE_DEPTH = 4

// node:sqlite reports the extended result code as `errcode`; the primary code is its low byte. The driver and the
// migrator may each wrap the native error.
function sqliteResultCode(error: unknown, depth = 0): number | undefined {
  if (depth > MAX_CAUSE_DEPTH) return undefined
  if (Predicate.hasProperty(error, 'errcode') && Predicate.isNumber(error.errcode)) return error.errcode & 0xff
  if (Predicate.hasProperty(error, 'reason')) {
    const code = sqliteResultCode(error.reason, depth + 1)
    if (code !== undefined) return code
  }
  return Predicate.hasProperty(error, 'cause') ? sqliteResultCode(error.cause, depth + 1) : undefined
}

export function isDamagedDatabaseFailure(error: unknown): boolean {
  const code = sqliteResultCode(error)
  return code === SQLITE_CORRUPT || code === SQLITE_NOTADB
}

/** Every other failure passes through unchanged. */
export const recogniseDamagedDatabase =
  (store: OwnedStore, filename: string) =>
  <E>(error: E): E | DamagedDatabase =>
    isDamagedDatabaseFailure(error) ? DamagedDatabase.forFile(store, filename) : error
