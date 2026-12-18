import * as Sqlite from '@effect/sql-sqlite-node'
import * as Cause from 'effect/Cause'
import * as Effect from 'effect/Effect'
import * as Exit from 'effect/Exit'
import * as Option from 'effect/Option'
import * as Schema from 'effect/Schema'
import * as SqlClient from 'effect/sql/SqlClient'
import * as SqlSchema from 'effect/sql/SqlSchema'

import { decodeInputWith, mapNoSuchElement, mapSchemaError } from '@/infrastructure/sqlite/sql-schema-support.js'
import { decodeInput, orInvalidData, orNotFound, storedData } from '@/infrastructure/sqlite/workspace/store-support.js'
import { WorkspaceStoreError } from '@/shared/schemas/workspace-store.js'

import { describe, expect, it } from './support/effect.js'

class StoreFailure extends Schema.TaggedError<StoreFailure>()('StoreFailure', { reason: Schema.String }) {}

const itemRow = Schema.Struct({
  id: Schema.String,
  done: Schema.BooleanFromBit,
  tags: Schema.fromJsonString(Schema.Array(Schema.String)),
})

const withItems = <A, E>(effect: (sql: SqlClient.SqlClient) => Effect.Effect<A, E>) =>
  Effect.gen(function* () {
    const sql = yield* SqlClient.SqlClient
    yield* sql`CREATE TABLE item (id TEXT PRIMARY KEY, done INTEGER NOT NULL, tags TEXT NOT NULL)`
    yield* sql`INSERT INTO item (id, done, tags) VALUES ('a', 1, '["x","y"]'), ('broken', 2, 'not json')`
    return yield* effect(sql)
  }).pipe(Effect.provide(Sqlite.SqliteClient.layer({ filename: ':memory:' })))

const findItem = (sql: SqlClient.SqlClient) =>
  SqlSchema.findOneOption({
    Request: Schema.String,
    Result: itemRow,
    execute: id => sql`SELECT id, done, tags FROM item WHERE id = ${id}`,
  })

const requireItem = (sql: SqlClient.SqlClient) =>
  SqlSchema.findOne({
    Request: Schema.String,
    Result: itemRow,
    execute: id => sql`SELECT id, done, tags FROM item WHERE id = ${id}`,
  })

const failureOf = <A, E>(exit: Exit.Exit<A, E>) =>
  Exit.isFailure(exit) ? Option.getOrUndefined(Cause.findErrorOption(exit.cause)) : undefined

describe('sql-schema-support', () => {
  it.effect('decodes camelCase rows with bit booleans and JSON columns', () =>
    withItems(sql =>
      Effect.gen(function* () {
        expect(yield* findItem(sql)('a')).toEqual(Option.some({ id: 'a', done: true, tags: ['x', 'y'] }))
        expect(yield* findItem(sql)('missing')).toEqual(Option.none())
      }),
    ),
  )

  it.effect('mapSchemaError replaces a failed row decode and leaves other failures alone', () =>
    withItems(sql =>
      Effect.gen(function* () {
        const toStoreFailure = mapSchemaError(() => new StoreFailure({ reason: 'invalid' }))
        expect(failureOf(yield* Effect.exit(toStoreFailure(findItem(sql)('broken'))))).toEqual(
          new StoreFailure({ reason: 'invalid' }),
        )
        const other = new StoreFailure({ reason: 'database' })
        expect(failureOf(yield* Effect.exit(toStoreFailure(Effect.fail(other))))).toBe(other)
      }),
    ),
  )

  it.effect('mapNoSuchElement replaces the empty result of findOne', () =>
    withItems(sql =>
      Effect.gen(function* () {
        const toMissing = mapNoSuchElement(() => new StoreFailure({ reason: 'missing' }))
        expect(yield* toMissing(requireItem(sql)('a'))).toEqual({ id: 'a', done: true, tags: ['x', 'y'] })
        expect(failureOf(yield* Effect.exit(toMissing(requireItem(sql)('missing'))))).toEqual(
          new StoreFailure({ reason: 'missing' }),
        )
      }),
    ),
  )

  it.effect('decodeInputWith validates untyped input without exposing the schema issue', () =>
    Effect.gen(function* () {
      const decodeCount = decodeInputWith(() => new StoreFailure({ reason: 'bad input' }))(Schema.Finite)
      expect(yield* decodeCount(3)).toBe(3)
      expect(failureOf(yield* Effect.exit(decodeCount('3')))).toEqual(new StoreFailure({ reason: 'bad input' }))
    }),
  )
})

describe('workspace store mappings', () => {
  const invalid = (message: string) => new WorkspaceStoreError({ code: 'invalid-data', message })

  it.effect('orInvalidData and storedData give invalid-data with a fixed message', () =>
    withItems(sql =>
      Effect.gen(function* () {
        expect(failureOf(yield* Effect.exit(findItem(sql)('broken').pipe(orInvalidData('Item is invalid'))))).toEqual(
          invalid('Item is invalid'),
        )
        expect(failureOf(yield* Effect.exit(storedData(findItem(sql)('broken'))))).toEqual(
          invalid('Stored workspace data failed validation'),
        )
      }),
    ),
  )

  it.effect('orNotFound gives not-found with a fixed message', () =>
    withItems(sql =>
      Effect.gen(function* () {
        expect(
          failureOf(yield* Effect.exit(requireItem(sql)('missing').pipe(orNotFound('Item was not found')))),
        ).toEqual(new WorkspaceStoreError({ code: 'not-found', message: 'Item was not found' }))
      }),
    ),
  )

  it.effect('decodeInput fails with invalid-data and the given message', () =>
    Effect.gen(function* () {
      const decodeCommand = decodeInput(Schema.Struct({ commandId: Schema.NonEmptyString }), 'Command is invalid')
      expect(yield* decodeCommand({ commandId: 'c-1' })).toEqual({ commandId: 'c-1' })
      expect(failureOf(yield* Effect.exit(decodeCommand({ commandId: '' })))).toEqual(invalid('Command is invalid'))
    }),
  )
})
