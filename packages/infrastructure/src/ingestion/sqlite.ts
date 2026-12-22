import { createRequire } from 'node:module'

import * as Predicate from 'effect/Predicate'

const requireForSqlite = createRequire(import.meta.url)

type Row = Record<string, unknown>

export type SqliteDatabase = {
  query<T extends Row = Row>(sql: string, params?: unknown[]): T[]
  close(): void
}

type DatabaseSyncCtor = new (
  path: string,
  options?: { readOnly?: boolean },
) => {
  prepare(sql: string): { all(...params: unknown[]): Row[] }
  exec?(sql: string): void
  close(): void
}

let DatabaseSync: DatabaseSyncCtor | null = null
let loadAttempted = false
let loadError: string | null = null

const textDecoder = new TextDecoder('utf-8', { fatal: false })

// node:sqlite aborts the process when a TEXT column holds invalid UTF-8, common in Cursor chat blobs. Select such
// columns as `CAST(... AS BLOB)` and decode them here.
export function blobToText(value: Uint8Array | string | null | undefined): string {
  if (value == null) return ''
  if (typeof value === 'string') return value
  return textDecoder.decode(value)
}

// Node 22 and 23 emit an ExperimentalWarning on first load; only that warning is silenced.
function loadDriver(): boolean {
  if (loadAttempted) return DatabaseSync !== null
  loadAttempted = true

  const origEmit = process.emit.bind(process)
  let restored = false
  const restore = () => {
    if (restored) return
    restored = true
    process.emit = origEmit
  }

  // eslint-disable-next-line @typescript-eslint/no-explicit-any -- process.emit's overload union is not worth matching here; the any cast avoids chasing it.
  process.emit = function patchedEmit(this: NodeJS.Process, event: string, ...args: any[]): boolean {
    if (event === 'warning') {
      const warning = args[0] as { name?: string; message?: string } | undefined
      if (
        warning?.name === 'ExperimentalWarning' &&
        typeof warning.message === 'string' &&
        /SQLite/i.test(warning.message)
      ) {
        return false
      }
    }
    // eslint-disable-next-line @typescript-eslint/no-explicit-any -- origEmit is the saved overloaded process.emit, so forwarding the untyped args through .call needs the cast.
    return (origEmit as any).call(this, event, ...args)
  } as typeof process.emit

  try {
    const mod = requireForSqlite('node:sqlite') as { DatabaseSync: DatabaseSyncCtor }
    DatabaseSync = mod.DatabaseSync
    return true
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err)
    loadError =
      'SQLite-based providers (Cursor, OpenCode) need Node 22+ with the node:sqlite module.\n' +
      `Current Node: ${process.version}.\n` +
      'Upgrade Node (https://nodejs.org) and restart the app.\n' +
      `(underlying error: ${message})`
    return false
  } finally {
    process.nextTick(restore)
  }
}

export function isSqliteAvailable(): boolean {
  return loadDriver()
}

export function getSqliteLoadError(): string {
  return loadError ?? 'SQLite driver not available'
}

export function isSqliteBusyError(err: unknown): boolean {
  const visited = new Set<object>()
  for (let error = err; Predicate.isObject(error) && !visited.has(error); error = error.cause) {
    visited.add(error)
    const code = typeof error.code === 'string' ? error.code : ''
    const errcode = typeof error.errcode === 'number' ? error.errcode : null
    const message = [
      typeof error.message === 'string' ? error.message : '',
      typeof error.errstr === 'string' ? error.errstr : '',
    ].join(' ')

    if (
      errcode === 5 ||
      errcode === 6 ||
      code === 'SQLITE_BUSY' ||
      code === 'SQLITE_LOCKED' ||
      /\bSQLITE_(BUSY|LOCKED)\b|database (?:is |table is )?locked/i.test(message)
    )
      return true
  }
  return false
}

export function openDatabase(path: string): SqliteDatabase {
  if (!loadDriver() || DatabaseSync === null) {
    throw new Error(getSqliteLoadError())
  }

  const db = new DatabaseSync(path, { readOnly: true })
  try {
    db.exec?.('PRAGMA busy_timeout = 1000')
  } catch {
    // Best effort: some Node builds do not expose exec.
  }

  return {
    query<T extends Row = Row>(sql: string, params: unknown[] = []): T[] {
      return db.prepare(sql).all(...params) as T[]
    },
    close() {
      db.close()
    },
  }
}
