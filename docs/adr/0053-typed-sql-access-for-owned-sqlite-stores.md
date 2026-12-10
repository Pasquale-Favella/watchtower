# Typed SQL access for owned SQLite stores

Status: accepted
Related: ADR 0031 (versioned ledger migrations), ADR 0032 (Effect-first backend), ADR 0034 (Effect Schema as contract
authority), ADR 0039 (agent workspace domain and execution).

## Context

Watchtower owns two SQLite databases: the ledger (`src/infrastructure/sqlite/ledger-*.ts`, `port.ts`) and the
workspace store (`src/infrastructure/sqlite/workspace`). Both run on `@effect/sql-sqlite-node` over `node:sqlite`
with tagged `sql` templates, and both migrate through `runSqliteMigrations` (one record per migration, the
workspace keeps one file per migration under `workspace/migrations`).

Row access grew three styles side by side: `rows[0]` checks followed by an inline
`Schema.decodeUnknownEffect(schema)(row)`, manual mapping (`String(row.id)`, snake_case to camelCase by hand), and
a few `effect/sql/SqlSchema` queries (`side-chats.ts`, `delegations.ts`). Every inline decode restates its own
error mapping, and an unmapped one turns a corrupt row into a generic database failure by accident rather than by
decision. Most workspace rows are JSON payload documents with a handful of mirror columns for indexes.

We evaluated Drizzle ORM as the alternative, with a prototype on `node:sqlite` and Effect 4:

- Its Effect 4 integration exists only in the drizzle-orm 1.0 release candidate.
- drizzle-kit rebuilds a SQLite table (most column changes) by emitting `PRAGMA foreign_keys=OFF`, which SQLite
  ignores inside the migration transaction. Reproduced: the rebuild either fails with a FOREIGN KEY constraint error or
  silently cascades deletes into child tables.
- Our payload documents are JSON columns; a table-level schema types the mirror columns but adds little to the
  documents, which the domain Schemas already describe.
- Adopting it means rewriting about 255 statements and 63 transactions, plus moving the migration journal to its
  format.

## Decision

`effect/sql/SqlSchema` is the standard for every query in `src/infrastructure/sqlite/**` (the stores we own).
Readers of third-party provider databases (`src/infrastructure/provider-adapters`, `makeProviderSqlite`) are out of
scope: they tolerate foreign schemas and keep their lenient row decoding.

- A statement whose rows are read is a `SqlSchema` function (`findAll`, `findOne`, `findOneOption`,
  `findNonEmpty`) with a `Request` and a `Result` schema. Columns are aliased to camelCase in SQL
  (`t.project_id AS "projectId"`) so a row decodes straight into its schema; no manual row mapping, no `rows[0]`
  checks (`findOneOption`/`findOne` instead). JSON columns decode with `Schema.fromJsonString(schema)`
  (`payloadColumn` for `payload`), 0/1 integers with `Schema.BooleanFromBit`.
- Writes and existence probes (`SELECT 1 ... LIMIT 1`) have nothing to decode and may stay plain `sql` templates;
  use `SqlSchema.void` when the request itself needs encoding.
- `SchemaError` and `NoSuchElementError` never cross a port as such where the port has its own error. The shared
  helpers in `src/infrastructure/sqlite/sql-schema-support.ts` (`mapSchemaError`, `mapNoSuchElement`,
  `decodeInputWith`) are wrapped once per store: the workspace store uses `orInvalidData(message)`,
  `storedData`, `orNotFound(message)` and `decodeInput(schema, message)` from `workspace/store-support.ts`, each
  with a fixed message. The ledger ports already expose `SqlError | Schema.SchemaError`, so ledger queries need no
  mapping; an absent row stays `null` through `findOneOption`.
- Inline `Schema.decodeUnknown*` is not allowed in `src/infrastructure/sqlite/**`: `eslint.config.mjs` bans it,
  with an explicit list of the modules not migrated yet that only shrinks.
- Migration safety: `tests/workspace-migrations.test.ts` and `tests/ledger-schema-snapshot.test.ts` compare
  `sqlite_master` after all migrations with a committed fixture, so a query migration cannot change a schema
  unnoticed.
- Behaviour does not change during the migration: same SQL semantics, the same error codes and messages crossing the
  port, the same persisted formats.

## Consequences

- One way to read a row, with the error mapping visible at the call site
  (`findCoachChat(undefined).pipe(orInvalidData('Coach chat identity is invalid'))`). `coach-chats.ts` is the
  reference module.
- The migration happened module by module and is complete: the lint rule exempts only the two helper homes. `ledger-ingest-live.ts` keeps its single raw read because its port allows only `SqlError`.
- SQL stays hand-written SQLite, so schema typing remains in Effect Schema and the migrations stay hand-written.

Revisit Drizzle (or another typed query builder) when any of these holds: drizzle-orm 1.0 is generally available, the
foreign-key table-rebuild problem is fixed, a public record-based migrator exists that can take over our journal, or the
schema becomes relational enough that payload documents give way to real columns.
