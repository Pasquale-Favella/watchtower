import { Effect, Exit, Fiber } from 'effect'
import { beforeEach, describe, expect, it, vi } from 'vitest'

const io = vi.hoisted(() => ({ stat: vi.fn(), readFile: vi.fn() }))
vi.mock('fs/promises', () => ({ stat: io.stat, readFile: io.readFile }))

import { deferred } from '@watchtower/test-support/helpers/deferred'

import { MAX_SESSION_FILE_BYTES, readSessionFileEffect } from '../src/ingestion/fs-utils.js'
import { readSessionFileForTest } from './fixtures/fs-effects.js'

beforeEach(() => {
  io.stat.mockReset().mockResolvedValue({ size: 10 })
  io.readFile.mockReset().mockResolvedValue('session')
})

describe('session file stop', () => {
  it.each(['stat', 'readFile'] as const)('drains native %s before fiber interruption settles', async operation => {
    const started = deferred<undefined>()
    const released = deferred<undefined>()
    const nativeSettled = vi.fn()
    io[operation].mockImplementation(async () => {
      started.resolve(undefined)
      await released.promise
      nativeSettled()
      return operation === 'stat' ? { size: 10 } : 'session'
    })
    const fiber = Effect.runFork(readSessionFileEffect('/session'))
    await started.promise
    const interruption = Effect.runFork(Fiber.interrupt(fiber))
    await Effect.runPromise(Effect.yieldNow)
    expect(nativeSettled).not.toHaveBeenCalled()
    expect(fiber.pollUnsafe()).toBeUndefined()
    released.resolve(undefined)
    await Effect.runPromise(Fiber.join(interruption))
    expect(nativeSettled).toHaveBeenCalledOnce()
    expect(Exit.isFailure(await Effect.runPromise(Fiber.await(fiber)))).toBe(true)
    expect(io.readFile).toHaveBeenCalledTimes(operation === 'stat' ? 0 : 1)
  })

  it('retains default decoding and ordinary missing or oversized file behavior', async () => {
    await expect(readSessionFileForTest('/session')).resolves.toBe('session')
    expect(io.readFile).toHaveBeenCalledWith('/session', { encoding: 'utf-8' })
    io.stat.mockRejectedValueOnce(Object.assign(new Error('missing'), { code: 'ENOENT' }))
    await expect(readSessionFileForTest('/missing')).resolves.toBeNull()
    io.stat.mockResolvedValueOnce({ size: MAX_SESSION_FILE_BYTES + 1 })
    await expect(readSessionFileForTest('/oversized')).resolves.toBeNull()
    expect(io.readFile).toHaveBeenCalledOnce()
  })
})
