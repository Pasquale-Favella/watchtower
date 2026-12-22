import * as Schema from 'effect/Schema'

export const ownedStoreSchema = Schema.Literals(['ledger', 'workspace'])
export type OwnedStore = Schema.Schema.Type<typeof ownedStoreSchema>

/**
 * Holds no SQL, row data or driver text. Only the workspace store reaches the window this way; a
 * damaged ledger has its own recovery (`LedgerStatus`).
 */
export const damagedDatabaseSchema = Schema.Struct({ store: Schema.Literal('workspace'), filename: Schema.String })
export type DamagedDatabaseInfo = Schema.Schema.Type<typeof damagedDatabaseSchema>

const storeLabel: Record<OwnedStore, string> = { ledger: 'usage ledger', workspace: 'workspace' }

/** Watchtower never moves or deletes the file itself. */
export const DAMAGED_DATABASE_RECOVERY =
  'Quit Watchtower, move the file aside together with its -wal and -shm files (or restore them from a backup), then ' +
  'start Watchtower again.'

export function damagedDatabaseTitle(store: DamagedDatabaseInfo['store']): string {
  return `The ${storeLabel[store]} database is damaged and cannot be opened.`
}

/**
 * Also used for the ledger: the db-worker fails its open with this before the owner turns it into
 * `LedgerStatus`.
 */
export function damagedDatabaseMessage({
  store,
  filename,
}: {
  readonly store: OwnedStore
  readonly filename: string
}): string {
  return `The ${storeLabel[store]} database is damaged and cannot be opened: ${filename}. ${DAMAGED_DATABASE_RECOVERY}`
}
