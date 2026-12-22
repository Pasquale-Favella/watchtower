import * as Effect from 'effect/Effect'
import * as Result from 'effect/Result'
import * as Schema from 'effect/Schema'
import type * as Scope from 'effect/Scope'

import { isSqliteBusyError, openDatabase, type SqliteDatabase } from '../ingestion/sqlite.js'

type Row = Record<string, unknown>

export class ProviderDatabaseError extends Schema.TaggedError<ProviderDatabaseError>()('ProviderDatabaseError', {
  provider: Schema.String,
  operation: Schema.Literals(['open', 'read', 'close']),
  // SQLite result code, when the driver gave one.
  code: Schema.optional(Schema.String),
  errcode: Schema.optional(Schema.Number),
  cause: Schema.Defect(),
}) {
  override get message(): string {
    return `${this.provider} database ${this.operation} failed`
  }
}

export type ProviderDatabaseOperation = ProviderDatabaseError['operation']

// May be closed early and again by its scope's finalizer; `closeOwned` closes it once.
export type OwnedDatabase = { readonly db: SqliteDatabase; closed: boolean }

export function toError(cause: unknown): Error {
  return cause instanceof Error ? cause : new Error(String(cause), { cause })
}

export function isProviderDatabaseError(
  value: unknown,
  operation?: ProviderDatabaseOperation,
): value is ProviderDatabaseError {
  return value instanceof ProviderDatabaseError && (operation === undefined || value.operation === operation)
}

// Takes a complete statement, never a table name to splice into SQL. Selecting a row also catches a listed table
// with a corrupt btree.
// A busy error is thrown again: treating a locked database as empty would record the period as scanned.
export function tableIsReadable(db: SqliteDatabase, statement: string): boolean {
  try {
    db.query<{ one: number }>(statement)
    return true
  } catch (err) {
    if (isSqliteBusyError(err)) throw err
    return false
  }
}

export interface ProviderSqlite {
  readonly provider: string
  readonly error: (operation: ProviderDatabaseOperation, cause: unknown) => ProviderDatabaseError
  // Read-only; the caller must close it.
  readonly open: (path: string) => Effect.Effect<SqliteDatabase, ProviderDatabaseError>
  readonly close: (db: SqliteDatabase) => Effect.Effect<void, ProviderDatabaseError>
  readonly openOwned: (path: string) => Effect.Effect<OwnedDatabase, ProviderDatabaseError>
  readonly closeOwned: (owned: OwnedDatabase) => Effect.Effect<void, ProviderDatabaseError>
  // A close failure in the scope finalizer is a defect: call `closeOwned` first to handle it.
  readonly acquire: (path: string) => Effect.Effect<OwnedDatabase, ProviderDatabaseError, Scope.Scope>
  readonly read: <A>(evaluate: () => A) => Effect.Effect<A, ProviderDatabaseError>
  readonly query: <A extends Row = Row>(
    db: SqliteDatabase,
    sql: string,
    params?: ReadonlyArray<unknown>,
  ) => Effect.Effect<A[], ProviderDatabaseError>
  // Rows that do not decode are dropped.
  readonly rows: <S extends Schema.Decoder<unknown>>(
    schema: S,
  ) => (
    db: SqliteDatabase,
    sql: string,
    params?: ReadonlyArray<unknown>,
  ) => Effect.Effect<Array<S['Type']>, ProviderDatabaseError>
  // Probes are complete statements. Any failure reads as `false`, a busy database included; use `tableIsReadable`
  // when that must surface.
  readonly hasTables: (db: SqliteDatabase, probes: ReadonlyArray<string>) => Effect.Effect<boolean>
  // A read failure wins over a close failure.
  readonly withDatabase: <A>(path: string, read: (db: SqliteDatabase) => A) => Effect.Effect<A, ProviderDatabaseError>
}

export function makeProviderSqlite(provider: string): ProviderSqlite {
  const error = (operation: ProviderDatabaseOperation, cause: unknown): ProviderDatabaseError => {
    const exception = toError(cause) as Error & { code?: unknown; errcode?: unknown }
    return new ProviderDatabaseError({
      provider,
      operation,
      cause: exception,
      ...(typeof exception.code === 'string' ? { code: exception.code } : {}),
      ...(typeof exception.errcode === 'number' ? { errcode: exception.errcode } : {}),
    })
  }

  const open = (path: string) => Effect.try({ try: () => openDatabase(path), catch: cause => error('open', cause) })
  const close = (db: SqliteDatabase) => Effect.try({ try: () => db.close(), catch: cause => error('close', cause) })
  const openOwned = (path: string) => Effect.map(open(path), (db): OwnedDatabase => ({ db, closed: false }))
  const closeOwned = (owned: OwnedDatabase) =>
    Effect.suspend(() => {
      if (owned.closed) return Effect.void
      owned.closed = true
      return close(owned.db)
    })
  const read = <A>(evaluate: () => A) => Effect.try({ try: evaluate, catch: cause => error('read', cause) })
  const query = <A extends Row = Row>(db: SqliteDatabase, sql: string, params?: ReadonlyArray<unknown>) =>
    read(() => db.query<A>(sql, params ? [...params] : undefined))

  return {
    provider,
    error,
    open,
    close,
    openOwned,
    closeOwned,
    acquire: path => Effect.acquireRelease(openOwned(path), owned => closeOwned(owned).pipe(Effect.orDie)),
    read,
    query,
    rows: schema => {
      const decode = Schema.decodeUnknownResult(schema)
      return (db, sql, params) =>
        Effect.map(query(db, sql, params), rows =>
          rows.flatMap(row => {
            const decoded = decode(row)
            return Result.isSuccess(decoded) ? [decoded.success] : []
          }),
        )
    },
    hasTables: (db, probes) =>
      read(() => {
        for (const probe of probes) db.query(probe)
        return true
      }).pipe(Effect.catch(() => Effect.succeed(false))),
    withDatabase: Effect.fnUntraced(function* <A>(
      path: string,
      evaluate: (db: SqliteDatabase) => A,
    ): Effect.fn.Return<A, ProviderDatabaseError> {
      const result = yield* Effect.acquireUseRelease(open(path), db => Effect.result(read(() => evaluate(db))), close)
      if (Result.isFailure(result)) return yield* Effect.fail(result.failure)
      return result.success
    }),
  }
}
