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
- The proposed workspace effect outbox (ADR 0052) would change how intents are stored; until it is accepted, keep the
  current per-intent tables and their state names.
