import { link, open, readFile, rm, stat, writeFile } from 'node:fs/promises'
import { uptime } from 'node:os'
import { join } from 'node:path'
import { setTimeout as sleep } from 'node:timers/promises'

const BOOT_ID_FILE = '/proc/sys/kernel/random/boot_id'

/** Differs after every start of a Linux machine; empty on other systems. */
export const readBootId = (): Promise<string> =>
  readFile(BOOT_ID_FILE, 'utf8').then(
    id => id.trim(),
    () => '',
  )

/** Taking over a lock is a few file operations, so an older guard was left by a crash. */
const TAKEOVER_LIMIT_MS = 10_000
const TAKEOVER_RETRY_MS = 50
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

/** False when the file exists. Linked into place, so nobody reads a lock that has no owner yet. */
async function create(path: string, content: string): Promise<boolean> {
  const complete = `${path}.${process.pid}`
  await writeFile(complete, content)
  try {
    await link(complete, path)
    return true
  } catch (error) {
    if (hasCode(error, 'EEXIST')) return false
    throw error
  } finally {
    await rm(complete, { force: true })
  }
}

/** Runs alone among the processes that found the same lock, or two could each remove the other's new one. */
async function alone<A>(path: string, use: () => Promise<A>): Promise<A> {
  const guard = `${path}.takeover`
  while (true) {
    try {
      await (await open(guard, 'wx')).close()
      break
    } catch (error) {
      if (!hasCode(error, 'EEXIST')) throw error
      if ((await modifiedAt(guard)) < Date.now() - TAKEOVER_LIMIT_MS) await rm(guard, { force: true })
      else await sleep(TAKEOVER_RETRY_MS)
    }
  }
  try {
    return await use()
  } finally {
    await rm(guard, { force: true })
  }
}

/**
 * One server per data directory because the ledger has a single writer (ADR 0023). A lock left by a dead process is
 * taken over. Null when another server holds it; otherwise releases it when called.
 */
export async function lockDataDirectory(dataDir: string, bootId: string): Promise<(() => Promise<void>) | null> {
  const path = join(dataDir, 'server.lock')
  const content = `${process.pid}\n${bootId}`
  const unlock = () => rm(path, { force: true })
  if (await create(path, content)) return unlock
  if (await isHeld(path, bootId)) return null
  return alone(path, async () => {
    if (await isHeld(path, bootId)) return null
    await rm(path, { force: true })
    return (await create(path, content)) ? unlock : null
  })
}
