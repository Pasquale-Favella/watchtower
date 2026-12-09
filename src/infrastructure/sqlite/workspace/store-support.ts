import * as Effect from 'effect/Effect'
import type * as FileSystem from 'effect/FileSystem'
import type * as Path from 'effect/Path'
import * as Schema from 'effect/Schema'
import * as SqlClient from 'effect/sql/SqlClient'

import { WorkspaceStoreError } from '@/shared/schemas/workspace-store.js'

export const safeError = (code: ConstructorParameters<typeof WorkspaceStoreError>[0]['code'], message: string) =>
  new WorkspaceStoreError({ code, message })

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
      Effect.mapError(() => safeError('invalid-data', 'Stored workspace data failed validation')),
    )

/** A row whose `payload` column stores `schema` as JSON text. */
export const payloadColumn = <S extends Schema.Constraint>(schema: S) =>
  Schema.Struct({ payload: Schema.fromJsonString(schema) })

/** A stored row that fails its schema raises the same invalid-data error as {@link decodeJson}; database errors pass through. */
export const storedData = <A, E, R>(
  effect: Effect.Effect<A, E, R>,
): Effect.Effect<A, Exclude<E, Schema.SchemaError> | WorkspaceStoreError, R> =>
  Effect.mapError(effect, error =>
    Schema.isSchemaError(error) ? safeError('invalid-data', 'Stored workspace data failed validation') : error,
  ) as Effect.Effect<A, Exclude<E, Schema.SchemaError> | WorkspaceStoreError, R>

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
          : safeError('database-unavailable', 'Workspace database operation failed'),
      ),
    ) as Effect.Effect<A, WorkspaceStoreError>
