import * as Effect from 'effect/Effect'

import { ledgerMigrations } from '@/infrastructure/sqlite/ledger/migrations/registry.js'
import { configureOwnedStoreConnection } from '@/infrastructure/sqlite/owned-store.js'
import { runSqliteMigrations } from '@/infrastructure/sqlite/sqlite-migrations.js'

export { UnsupportedLedgerSchemaVersion } from '@/infrastructure/sqlite/sqlite-migrations.js'

export const initializeLedger = configureOwnedStoreConnection.pipe(
  Effect.andThen(runSqliteMigrations(ledgerMigrations)),
)
