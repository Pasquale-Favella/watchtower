import { open, readFile, rm } from 'node:fs/promises'
import { join } from 'node:path'

const BOOT_ID_FILE = '/proc/sys/kernel/random/boot_id'

/** Differs after every start of a Linux machine; empty on other systems. */
export const readBootId = (): Promise<string> =>
  readFile(BOOT_ID_FILE, 'utf8').then(
    id => id.trim(),
    () => '',
  )

function isAlive(pid: number): boolean {
  try {
    process.kill(pid, 0)
    return true
  } catch (error) {
    return (error as NodeJS.ErrnoException).code === 'EPERM'
  }
}

function isHeld(lock: string, bootId: string): boolean {
  const [pid = '', lockBootId = ''] = lock.split('\n')
  // After a power cut the process id often belongs to another program, since ids start over.
  if (bootId && lockBootId && lockBootId !== bootId) return false
  const owner = Number.parseInt(pid, 10)
  return Number.isSafeInteger(owner) && owner > 0 && owner !== process.pid && isAlive(owner)
}

/** Takes the data directory for this process. Null when another server holds it; otherwise releases it when called. */
export async function lockDataDirectory(dataDir: string, bootId: string): Promise<(() => Promise<void>) | null> {
  const path = join(dataDir, 'server.lock')
  for (let attempt = 0; attempt < 2; attempt++) {
    try {
      const handle = await open(path, 'wx')
      await handle.writeFile(`${process.pid}\n${bootId}`)
      await handle.close()
      return () => rm(path, { force: true })
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw error
      if (isHeld(await readFile(path, 'utf8').catch(() => ''), bootId)) return null
      await rm(path, { force: true })
    }
  }
  return null
}
