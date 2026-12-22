import type { SqliteMigration } from '../../sqlite-migrations.js'
import { migration as migration001 } from './001_initial_ledger_schema.js'
import { migration as migration002 } from './002_index_session_detail_reads.js'

// A recorded migration is identified by its version and name: never rename, reorder or remove an entry, only append.
export const ledgerMigrations: readonly SqliteMigration[] = [migration001, migration002]
