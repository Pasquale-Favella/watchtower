import { readFile, rename, rm, stat, writeFile } from 'node:fs/promises'
import { uptime } from 'node:os'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { setTimeout as sleep } from 'node:timers/promises'

const BOOT_ID_FILE = '/proc/sys/kernel/random/boot_id'

/** Differs after every start of a Linux machine; empty on other systems. */
export const readBootId = (): Promise<string> =>
  readFile(BOOT_ID_FILE, 'utf8').then(
    id => id.trim(),
    () => '',
  )

const GUARD_RETRY_MS = 20
const SQLITE_BUSY = 5
/** macOS has no boot id, and its start time is only as exact as the clock. */
const CLOCK_MARGIN_MS = 60_000

const hasCode = (error: unknown, code: string): boolean => (error as NodeJS.ErrnoException).code === code

function isAlive(pid: number): boolean {
  try {
    process.kill(pid, 0)
    return true
  } catch (error) {
    return hasCode(error, 'EPERM')
  }
}

const modifiedAt = (path: string): Promise<number> =>
  stat(path).then(
    file => file.mtimeMs,
    () => Date.now(),
  )

async function isHeld(path: string, bootId: string): Promise<boolean> {
  const [pid = '', lockBootId = ''] = (await readFile(path, 'utf8').catch(() => '')).split('\n')
  // After a power cut the process id often belongs to another program, since ids start over.
  if (bootId && lockBootId && lockBootId !== bootId) return false
  if (process.platform === 'darwin' && (await modifiedAt(path)) < Date.now() - uptime() * 1_000 - CLOCK_MARGIN_MS)
    return false
  const owner = Number.parseInt(pid, 10)
  return Number.isSafeInteger(owner) && owner > 0 && owner !== process.pid && isAlive(owner)
}

/**
 * Runs alone among the servers that start in this directory. An SQLite lock, because the system releases it when its
 * process ends: a crash leaves nothing to clean up.
 */
async function alone<A>(guard: string, use: () => Promise<A>): Promise<A> {
  const database = new DatabaseSync(guard)
  try {
    while (true) {
      try {
        database.exec('BEGIN EXCLUSIVE')
        break
      } catch (error) {
        if ((error as { errcode?: number }).errcode !== SQLITE_BUSY) throw error
        await sleep(GUARD_RETRY_MS)
      }
    }
    return await use()
  } finally {
    database.close()
  }
}

/**
 * One server per data directory because the ledger has a single writer (ADR 0023). A lock left by a dead process is
 * taken over. Null when another server holds it; otherwise releases it when called.
 */
export async function lockDataDirectory(dataDir: string, bootId: string): Promise<(() => Promise<void>) | null> {
  const path = join(dataDir, 'server.lock')
  return alone(`${path}.guard`, async () => {
    if (await isHeld(path, bootId)) return null
    const complete = `${path}.new`
    await writeFile(complete, `${process.pid}\n${bootId}`)
    await rename(complete, path)
    return () => rm(path, { force: true })
  })
}
