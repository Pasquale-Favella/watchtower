import * as Effect from 'effect/Effect'
import * as Result from 'effect/Result'
import * as Schema from 'effect/Schema'
import type * as Scope from 'effect/Scope'

import { isSqliteBusyError, openDatabase, type SqliteDatabase } from '@/infrastructure/ingestion/sqlite.js'

/// Shared database access for the providers that read a tool's SQLite store.
/// Each adapter builds one handle with `makeProviderSqlite(provider)` and keeps
/// its own control flow (when to close early, which failures to swallow); this
/// module owns only opening, reading and closing, and the error they fail with.

type Row = Record<string, unknown>

export class ProviderDatabaseError extends Schema.TaggedError<ProviderDatabaseError>()('ProviderDatabaseError', {
  provider: Schema.String,
  operation: Schema.Literals(['open', 'read', 'close']),
  /// The SQLite result code of the underlying error, when the driver gave one.
  code: Schema.optional(Schema.String),
  errcode: Schema.optional(Schema.Number),
  cause: Schema.Defect(),
}) {
  override get message(): string {
    return `${this.provider} database ${this.operation} failed`
  }
}

export type ProviderDatabaseOperation = ProviderDatabaseError['operation']

/// A connection that may be closed early on the success path and again by its
/// scope's finalizer; `closeOwned` closes it once.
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

/// Whether a table exists AND can be read, from a COMPLETE statement the caller
/// supplied. It takes a finished statement rather than a table name so no name
/// is in scope to be concatenated into a query.
///
/// A `SELECT 1 … LIMIT 1` rather than a bare `sqlite_master` lookup, for two
/// reasons: a table can be listed while its btree is corrupt, and one row costs
/// the same on an empty table and a multi-million-row one, which
/// `SELECT COUNT(*)` does not.
///
/// A locked DB is not an empty one. Swallowing the busy error here would mark a
/// live-but-busy schema as absent, so the whole scan for the file would be
/// recorded as an empty (fully scanned) period — hence the re-throw.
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
  /// The tagged error for `operation`, keeping the original exception as its cause.
  readonly error: (operation: ProviderDatabaseOperation, cause: unknown) => ProviderDatabaseError
  /// Opens the file read-only (`openDatabase`); the caller closes it.
  readonly open: (path: string) => Effect.Effect<SqliteDatabase, ProviderDatabaseError>
  readonly close: (db: SqliteDatabase) => Effect.Effect<void, ProviderDatabaseError>
  readonly openOwned: (path: string) => Effect.Effect<OwnedDatabase, ProviderDatabaseError>
  /// Closes an owned connection once; later calls succeed without touching it.
  readonly closeOwned: (owned: OwnedDatabase) => Effect.Effect<void, ProviderDatabaseError>
  /// Opens an owned connection whose scope closes it if the caller has not. A
  /// close failure in that finalizer is a defect: callers that need to see it
  /// close explicitly with `closeOwned` first.
  readonly acquire: (path: string) => Effect.Effect<OwnedDatabase, ProviderDatabaseError, Scope.Scope>
  /// Runs a synchronous read, failing with a `read` error when it throws.
  readonly read: <A>(evaluate: () => A) => Effect.Effect<A, ProviderDatabaseError>
  readonly query: <A extends Row = Row>(
    db: SqliteDatabase,
    sql: string,
    params?: ReadonlyArray<unknown>,
  ) => Effect.Effect<A[], ProviderDatabaseError>
  /// Queries and keeps the rows that decode with `schema`, dropping the rest.
  readonly rows: <S extends Schema.Decoder<unknown>>(
    schema: S,
  ) => (
    db: SqliteDatabase,
    sql: string,
    params?: ReadonlyArray<unknown>,
  ) => Effect.Effect<Array<S['Type']>, ProviderDatabaseError>
  /// Whether every probe runs, each a COMPLETE statement such as
  /// `SELECT 1 FROM sessions WHERE 0` (never a table name spliced into SQL).
  /// Any failure, a busy database included, reads as `false`; use
  /// `tableIsReadable` where a busy database must surface.
  readonly hasTables: (db: SqliteDatabase, probes: ReadonlyArray<string>) => Effect.Effect<boolean>
  /// Opens `path`, runs `read` and closes it. A read failure wins over a close
  /// failure; a close failure after a successful read fails the effect.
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
