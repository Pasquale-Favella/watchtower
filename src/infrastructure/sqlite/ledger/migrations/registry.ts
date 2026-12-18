import { migration as migration001 } from '@/infrastructure/sqlite/ledger/migrations/001_initial_ledger_schema.js'
import { migration as migration002 } from '@/infrastructure/sqlite/ledger/migrations/002_index_session_detail_reads.js'
import type { SqliteMigration } from '@/infrastructure/sqlite/sqlite-migrations.js'

// Every ledger migration in the order it runs. A recorded migration is identified by its version and name, so an
// entry is never renamed, reordered or removed: a schema change is a new file appended at the end.
export const ledgerMigrations: readonly SqliteMigration[] = [migration001, migration002]
