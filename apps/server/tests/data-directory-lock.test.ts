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
