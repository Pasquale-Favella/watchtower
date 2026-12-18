import * as Effect from 'effect/Effect'
import type * as FileSystem from 'effect/FileSystem'
import type * as Path from 'effect/Path'
import * as Schema from 'effect/Schema'
import * as SqlClient from 'effect/sql/SqlClient'

import { decodeInputWith, mapNoSuchElement, mapSchemaError } from '@/infrastructure/sqlite/sql-schema-support.js'
import { WorkspaceStoreError } from '@/shared/schemas/workspace-store.js'

export const safeError = (code: ConstructorParameters<typeof WorkspaceStoreError>[0]['code'], message: string) =>
  new WorkspaceStoreError({ code, message })

/**
 * Keeps the failure a fixed error replaced, so the workspace worker can log what went wrong. `cause` is not a schema
 * field: it never crosses the worker protocol, and the worker logs only its class, schema path or SQLite result name.
 */
export const withCause = (error: WorkspaceStoreError, cause: unknown): WorkspaceStoreError => {
  Object.defineProperty(error, 'cause', { value: cause, enumerable: false, configurable: true, writable: true })
  return error
}

export const timestampSchema = Schema.String.check(
  Schema.isPattern(/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d+)?(?:Z|[+-]\d{2}:\d{2})$/),
)

export const encode = (value: unknown): string => JSON.stringify(value)

export const decodeJson =
  <A>(schema: Schema.Schema<A>) =>
  (json: string) =>
    Effect.try({
      try: () => JSON.parse(json) as unknown,
      catch: () => undefined,
    }).pipe(
      Effect.flatMap(Schema.decodeUnknownEffect(schema)),
      Effect.mapError(error => withCause(safeError('invalid-data', 'Stored workspace data failed validation'), error)),
    )

/** A row whose `payload` column stores `schema` as JSON text. */
export const payloadColumn = <S extends Schema.Constraint>(schema: S) =>
  Schema.Struct({ payload: Schema.fromJsonString(schema) })

/**
 * Turns a `SchemaError` (a `SqlSchema` query whose rows fail their schema) into `invalid-data` with a fixed
 * message: `findCoachChatRow().pipe(orInvalidData('Coach chat identity is invalid'))`. Other failures pass through.
 */
export const orInvalidData = (message: string) =>
  mapSchemaError(error => withCause(safeError('invalid-data', message), error))

/** Turns the `NoSuchElementError` of `SqlSchema.findOne` into `not-found` with a fixed message. */
export const orNotFound = (message: string) => mapNoSuchElement(() => safeError('not-found', message))

/** A stored row that fails its schema raises the same invalid-data error as {@link decodeJson}; database errors pass through. */
export const storedData = orInvalidData('Stored workspace data failed validation')

/**
 * A module-level decoder for untyped input (commands, page options) that fails with `invalid-data` and a fixed
 * message: `const decodeRenameTask = decodeInput(renameTaskCommandSchema, 'Task rename data is invalid')`.
 */
export const decodeInput = <S extends Schema.Constraint>(schema: S, message: string) =>
  decodeInputWith(error => withCause(safeError('invalid-data', message), error))(schema)

/** Runs an operation on the workspace connection and hides every non-domain failure behind a fixed error. */
export type WorkspaceStoreGuard = <A, E, R>(effect: Effect.Effect<A, E, R>) => Effect.Effect<A, WorkspaceStoreError>

/** What every aggregate module of the workspace store builds its operations from. */
export interface WorkspaceStoreContext {
  readonly sql: SqlClient.SqlClient
  readonly fs: FileSystem.FileSystem
  readonly path: Path.Path
  readonly guard: WorkspaceStoreGuard
}

export const makeGuard =
  (sql: SqlClient.SqlClient): WorkspaceStoreGuard =>
  <A, E, R>(effect: Effect.Effect<A, E, R>): Effect.Effect<A, WorkspaceStoreError> =>
    Effect.provideService(effect, SqlClient.SqlClient, sql).pipe(
      Effect.mapError(error =>
        error instanceof WorkspaceStoreError
          ? error
          : withCause(safeError('database-unavailable', 'Workspace database operation failed'), error),
      ),
    ) as Effect.Effect<A, WorkspaceStoreError>
