import { spawn } from 'node:child_process'
import { once } from 'node:events'
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import { afterEach, beforeEach, describe, expect, it } from 'vitest'

import { lockDataDirectory } from '../src/data-directory-lock.js'

// Alive for as long as the test runs, and never this process.
const LIVE_PID = process.ppid

describe('the lock of a data directory', () => {
  let dataDir: string
  beforeEach(async () => {
    dataDir = await mkdtemp(join(tmpdir(), 'watchtower-lock-'))
  })
  afterEach(() => rm(dataDir, { recursive: true, force: true }))

  /** Resolves to the largest number of servers that held the lock at once, 1 when it is exclusive. */
  const compete = async (rounds: number): Promise<number> => {
    const module = new URL('../src/data-directory-lock.ts', import.meta.url).href
    const script = `import(${JSON.stringify(module)}).then(async ({ lockDataDirectory }) => {
      const { mkdir, readdir, rm } = await import('node:fs/promises')
      const [, directory, held, rounds] = process.argv
      let most = 0
      for (let round = 0; round < Number(rounds); ) {
        const unlock = await lockDataDirectory(directory, 'this-boot')
        if (!unlock) continue
        round += 1
        await mkdir(held + '/' + process.pid)
        most = Math.max(most, (await readdir(held)).length)
        await rm(held + '/' + process.pid, { recursive: true })
        await unlock()
      }
      process.stdout.write(String(most))
    })`
    const held = await mkdtemp(join(tmpdir(), 'watchtower-held-'))
    const servers = Array.from({ length: 4 }, () =>
      spawn(
        process.execPath,
        ['--experimental-strip-types', '--no-warnings', '-e', script, dataDir, held, String(rounds)],
        { stdio: ['ignore', 'pipe', 'inherit'] },
      ),
    )
    const most = await Promise.all(servers.map(async server => Number((await once(server.stdout, 'data'))[0])))
    await rm(held, { recursive: true, force: true })
    return Math.max(...most)
  }

  it('has one owner while servers find a leftover, stop and start together', async () => {
    await writeFile(join(dataDir, 'server.lock'), `${LIVE_PID}\nearlier-boot`)
    expect(await compete(100)).toBe(1)
  }, 30_000)

  it('is refused while its owner runs', async () => {
    await writeFile(join(dataDir, 'server.lock'), `${LIVE_PID}\nthis-boot`)
    expect(await lockDataDirectory(dataDir, 'this-boot')).toBeNull()
  })

  it('is refused for a live owner that recorded no boot', async () => {
    await writeFile(join(dataDir, 'server.lock'), String(LIVE_PID))
    expect(await lockDataDirectory(dataDir, 'this-boot')).toBeNull()
  })

  it('is taken over when the machine restarted, even if the process id is in use again', async () => {
    await writeFile(join(dataDir, 'server.lock'), `${LIVE_PID}\nearlier-boot`)
    const unlock = await lockDataDirectory(dataDir, 'this-boot')
    expect(await readFile(join(dataDir, 'server.lock'), 'utf8')).toBe(`${process.pid}\nthis-boot`)
    await unlock?.()
    await expect(readFile(join(dataDir, 'server.lock'))).rejects.toThrow('ENOENT')
  })
})
