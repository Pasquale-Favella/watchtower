import { WorkspaceStoreError } from '@watchtower/shared/schemas/workspace-store'
import * as Effect from 'effect/Effect'
import type * as FileSystem from 'effect/FileSystem'
import type * as Path from 'effect/Path'
import * as Schema from 'effect/Schema'
import * as SqlClient from 'effect/sql/SqlClient'

import { decodeInputWith, mapNoSuchElement, mapSchemaError } from '../sql-schema-support.js'

export const safeError = (code: ConstructorParameters<typeof WorkspaceStoreError>[0]['code'], message: string) =>
  new WorkspaceStoreError({ code, message })

/**
 * `cause` is not a schema field, so it never crosses the worker protocol; the worker logs only its class, schema
 * path or SQLite result name.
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

export const payloadColumn = <S extends Schema.Constraint>(schema: S) =>
  Schema.Struct({ payload: Schema.fromJsonString(schema) })

/** Other failures pass through. */
export const orInvalidData = (message: string) =>
  mapSchemaError(error => withCause(safeError('invalid-data', message), error))

export const orNotFound = (message: string) => mapNoSuchElement(() => safeError('not-found', message))

export const storedData = orInvalidData('Stored workspace data failed validation')

export const decodeInput = <S extends Schema.Constraint>(schema: S, message: string) =>
  decodeInputWith(error => withCause(safeError('invalid-data', message), error))(schema)

/** Hides every non-domain failure behind a fixed error. */
export type WorkspaceStoreGuard = <A, E, R>(effect: Effect.Effect<A, E, R>) => Effect.Effect<A, WorkspaceStoreError>

export interface WorkspaceStoreContext {
  readonly sql: SqlClient.SqlClient
  readonly fs: FileSystem.FileSystem
  readonly path: Path.Path
  readonly guard: WorkspaceStoreGuard
}

/** The latest of a Task's own update and its newest execution event. `task` is the table or alias in the query. */
export const taskActivityAt = (sql: SqlClient.SqlClient, task: string) => sql`MAX(
    COALESCE(json_extract(CASE WHEN json_valid(${sql(`${task}.payload`)}) THEN ${sql(`${task}.payload`)} ELSE '{}' END, '$.updatedAt'), ''),
    COALESCE((SELECT MAX(e.occurred_at) FROM workspace_execution_event e WHERE e.task_id = ${sql(`${task}.id`)}), '')
  )`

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
