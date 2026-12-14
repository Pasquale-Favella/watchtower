import * as Schema from 'effect/Schema'

/** The databases Watchtower owns and opens itself. */
export const ownedStoreSchema = Schema.Literals(['ledger', 'workspace'])
export type OwnedStore = Schema.Schema.Type<typeof ownedStoreSchema>

/**
 * The damaged-database state the window shows: which store, and the file the user has to move aside or restore. It
 * holds no SQL, no row data and no driver text. Only the workspace store reaches the window this way; a damaged usage
 * ledger has its own degraded mode (`LedgerStatus`, `DamagedLedgerPanel`) with a rebuild.
 */
export const damagedDatabaseSchema = Schema.Struct({ store: Schema.Literal('workspace'), filename: Schema.String })
export type DamagedDatabaseInfo = Schema.Schema.Type<typeof damagedDatabaseSchema>

const storeLabel: Record<OwnedStore, string> = { ledger: 'usage ledger', workspace: 'workspace' }

/** What the user does about a damaged file. Watchtower never moves or deletes it itself. */
export const DAMAGED_DATABASE_RECOVERY =
  'Quit Watchtower, move the file aside together with its -wal and -shm files (or restore them from a backup), then ' +
  'start Watchtower again.'

/** One sentence naming the damaged store, without the path. */
export function damagedDatabaseTitle(store: DamagedDatabaseInfo['store']): string {
  return `The ${storeLabel[store]} database is damaged and cannot be opened.`
}

/** The whole recovery hint: the store, the file and what to do. The message of `DamagedDatabase` for either store
 *  (the db-worker still fails a damaged ledger open with it before the ledger owner turns it into `LedgerStatus`). */
export function damagedDatabaseMessage({
  store,
  filename,
}: {
  readonly store: OwnedStore
  readonly filename: string
}): string {
  return `The ${storeLabel[store]} database is damaged and cannot be opened: ${filename}. ${DAMAGED_DATABASE_RECOVERY}`
}
