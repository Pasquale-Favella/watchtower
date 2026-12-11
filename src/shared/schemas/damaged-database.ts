import * as Schema from 'effect/Schema'

/** The databases Watchtower owns and opens itself. */
export const ownedStoreSchema = Schema.Literals(['ledger', 'workspace'])
export type OwnedStore = Schema.Schema.Type<typeof ownedStoreSchema>

/**
 * An owned database file that is not readable SQLite: which store, and the file the user has to move aside or restore.
 * It holds no SQL, no row data and no driver text.
 */
export const damagedDatabaseSchema = Schema.Struct({ store: ownedStoreSchema, filename: Schema.String })
export type DamagedDatabaseInfo = Schema.Schema.Type<typeof damagedDatabaseSchema>

const storeLabel: Record<OwnedStore, string> = { ledger: 'usage ledger', workspace: 'workspace' }

/** What the user does about a damaged file. Watchtower never moves or deletes it itself. */
export const DAMAGED_DATABASE_RECOVERY =
  'Quit Watchtower, move the file aside together with its -wal and -shm files (or restore them from a backup), then ' +
  'start Watchtower again.'

/** One sentence naming the damaged store, without the path. */
export function damagedDatabaseTitle(store: OwnedStore): string {
  return `The ${storeLabel[store]} database is damaged and cannot be opened.`
}

/** The whole recovery hint: the store, the file and what to do. */
export function damagedDatabaseMessage({ store, filename }: DamagedDatabaseInfo): string {
  return `The ${storeLabel[store]} database is damaged and cannot be opened: ${filename}. ${DAMAGED_DATABASE_RECOVERY}`
}
