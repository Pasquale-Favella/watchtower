# Workspace store (SQLite): invariants

`workspace-store.ts` implements the `WorkspaceStore` port (`src/core/ports/workspace-store.ts`) on one SQLite
connection in the workspace worker. It composes one module per aggregate; the port and the worker RPC contract stay
stable when modules change. Domain rules come from ADR 0039 (Run ownership, epochs, delivery outcomes), ADR 0043
(bring-back) and ADR 0044 (Delegations and wakes).

## Migrations

- One file per migration in `migrations/NNN_snake_name.ts`, exporting `migration: SqliteMigration` with
  `version: NNN` and the same `name`. Register it at the end of `migrations/registry.ts`.
- Append-only. A recorded migration is identified by version and name, so never rename, reorder, edit or remove an
  entry once it shipped. A fix is a new migration (`017_repair_side_chat_schema` repairs what development builds
  recorded differently; use `IF NOT EXISTS` / `PRAGMA table_info` checks when a schema may already exist).
- `tests/workspace-migrations.test.ts` checks: every file registered exactly once in version order, a fresh database
  matches the recorded schema (`tests/fixtures/workspace-schema-snapshot.ts`), an upgrade from an intermediate version
  keeps rows, and a rerun is a no-op. Update the snapshot fixture in the same change as the migration.
- New columns need a default (or a backfill in the migration) so old rows stay valid.

## Aggregate modules

- Each module (`receipts`, `projects`, `tasks`, `dispatch`, `runtime-intents`, `follow-ups`, `side-chats`,
  `delegations`, `worker-recovery`, `*-reads`, ...) is a `makeX(ctx, deps)` function over `WorkspaceStoreContext`
  (`store-support.ts`). Dependencies are passed explicitly as `Pick<...>` of earlier modules; keep the build order in
  `makeService` acyclic. New tables get their own module rather than growing `dispatch.ts`.
- Every public operation goes through `guard`: non-domain failures become `database-unavailable` with a fixed
  message. Errors are `WorkspaceStoreError` with a code and a fixed message, never SQL or driver text.
- A command validates its input with Schema, checks its byte limit, then runs in one `sql.withTransaction`:
  replay the receipt by `commandId` first, check ownership/epoch/generation, write rows, append the execution event,
  save the receipt. State, events and receipts commit together or not at all.
- Event-producing writes append through `execution-records.ts` so sequences stay monotonic; readers page by sequence
  and high watermark.

## Effect outbox (ADR 0052)

- `outbox.ts` owns `workspace_effect_outbox`. A command that owes a side effect after commit calls
  `enqueueOutboxEffect` (or a helper built on it: `enqueueWake`, `enqueueFollowUpPump`) inside its own transaction,
  never in a second one. New entries are due at once (`available_at = 0`); only the dispatcher's clock sets later times.
- Every public operation that can reach an enqueue must be listed in `OUTBOX_WRITES`
  (`src/platform/electron/main/workspace/outbox-signal.ts`), which signals the dispatcher after the RPC reply.
  `tests/workspace-outbox-signal.test.ts` counts the enqueue call sites per module and fails until both are updated.
- `dedupe_key` is unique among pending rows only. Use it when one pending entry covers every identical request
  (`followUp.pump`, `delegation.wake:<id>:<settledAt>`); a claimed row never blocks a new request. Scope the key to
  what the handler acts on: a payload-specific effect (a wake owed by one settlement) keys on that payload, while a
  handler that reads current state (the pump scan) can coalesce under one key.
- Claim and settle accept only the current owner epoch (same rule as `claimDispatch`). `acquireOwnerEpoch` releases
  rows a retired epoch left `claimed` and drops `done` rows, in its own transaction. There are no time leases.
- The payload union (`src/shared/schemas/workspace-outbox.ts`) is a stored format: add tags and optional fields only.
  A row the current version cannot decode is settled `dead` (`invalid-payload`) by the claim, not handed out.
- `last_error` holds a fixed code (`outboxFailureCodeSchema`), never handler text.
- Steer, request response and dispatch keep their own intent tables (ADR 0039); do not move them into the outbox.

## Typed SQL access (ADR 0053)

Reference module: `coach-chats.ts`. Every owned-store module is migrated; the lint rule in `eslint.config.mjs`
exempts only the two helper homes (`sql-schema-support.ts`, `workspace/store-support.ts`).

Connection settings shared by both owned stores live in `../owned-store.ts` (`busy_timeout`, `temp_store=MEMORY`,
`DamagedDatabase` for SQLITE_CORRUPT/NOTADB on open).

- Every statement whose rows are read is a `SqlSchema` query (`findAll`, `findOne`, `findOneOption`,
  `findNonEmpty` from `effect/sql/SqlSchema`). Row schemas are module-level constants; the queries are built once
  inside `makeX(ctx)`, closing over `ctx.sql`, so module functions keep `R = never`. A query without input uses
  `Request: Schema.Void` and is called with `undefined`.
- Alias columns to camelCase in SQL (`t.project_id AS "projectId"`) and decode the row as is: no `String(row.x)`,
  no hand mapping. Use `findOneOption` (or `findOne` with `orNotFound`) instead of `rows[0]` checks.
  `Schema.BooleanFromBit` reads 0/1 columns (and encodes a boolean request field back to 0/1);
  `Schema.fromJsonString(schema)` reads JSON text columns.
- No inline `Schema.decodeUnknown*` in this folder (lint: `no-restricted-syntax`). Map failures at the call site
  with the helpers from `store-support.ts`:
  - `orInvalidData(message)`: `SchemaError` → `invalid-data` with that fixed message;
  - `storedData`: the same with "Stored workspace data failed validation";
  - `orNotFound(message)`: `NoSuchElementError` of `findOne` → `not-found`;
  - `decodeInput(schema, message)`: a module-level decoder for untyped input (commands, page options) failing with
    `invalid-data`.
- For a value that is already typed, use `Schema.decodeEffect`. An unmapped `SchemaError` becomes
  `database-unavailable` through `guard`; leave one unmapped only where the operation did not map it before.
- Writes and existence probes (`SELECT 1 ... LIMIT 1`) stay plain `sql` templates; use `SqlSchema.void` when the
  request needs encoding.
- A migration slice changes no behaviour: same SQL, same error codes and messages, same persisted formats.

## Payload decoding

- JSON payload columns are read through `decodeJson(schema)` or, in `SqlSchema` queries, `payloadColumn(schema)`
  (`Schema.fromJsonString`) wrapped in `storedData`. Both turn any parse or schema failure into
  `invalid-data` / "Stored workspace data failed validation"; a schema error message never leaves the store.
- Reads are strict on the row they return: a row that fails its schema fails the read; it is not silently skipped.
  Leniency lives in the schemas, not in the readers: a field added after rows were written is `Schema.optional`
  (callers default it, e.g. `accessMode ?? DEFAULT_AGENT_ACCESS_MODE`) or is backfilled by a migration.
  Never tighten a stored schema without a migration that rewrites existing rows.
- Mirror columns (`status`, `state`, `wake_state`, ...) duplicate fields of the payload for indexes. Update both in the
  same statement, as `delegations.ts` and `side-chats.ts` do.

## Tests

- Store tests open a real temporary database through `WorkspaceStoreLive` (`tests/delegation-store.test.ts`). New
  tests use `it.effect` from `tests/support/effect.ts`.
- Outbox tests seed rows through a second connection on the same file (`tests/workspace-outbox-store.test.ts`).
