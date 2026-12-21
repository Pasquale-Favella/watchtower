import * as Effect from 'effect/Effect'

import { ledgerMigrations } from './ledger/migrations/registry.js'
import { configureOwnedStoreConnection } from './owned-store.js'
import { runSqliteMigrations } from './sqlite-migrations.js'

export { UnsupportedLedgerSchemaVersion } from './sqlite-migrations.js'

export const initializeLedger = configureOwnedStoreConnection.pipe(
  Effect.andThen(runSqliteMigrations(ledgerMigrations)),
)
