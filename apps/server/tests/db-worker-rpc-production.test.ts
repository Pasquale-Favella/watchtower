import { mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { type AddressInfo, createServer, type Socket } from 'node:net'
import { join, resolve } from 'node:path'
import { Worker } from 'node:worker_threads'

import { externalDependencies } from '@watchtower/test-support/esbuild'
import { build } from 'esbuild'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'

import { prepareProviderFixture } from '../../desktop/scripts/fixtures/provider.cjs'
import { DbWorkerClient } from '../src/workers/client.js'
import type { DbWorkerData } from '../src/workers/protocol.js'

function addCodexSessionBurst(profile: string, count: number): void {
  const dateParts = new Date().toISOString().slice(0, 10).split('-')
  const year = dateParts[0]
  const month = dateParts[1]
  const day = dateParts[2]
  if (!year || !month || !day) throw new Error('failed to derive the controlled Codex fixture date')
  const sessionDirectory = join(profile, 'provider-fixtures', 'codex', 'sessions', year, month, day)
  const originalName = readdirSync(sessionDirectory).find(name => name.endsWith('.jsonl'))
  if (!originalName) throw new Error('controlled Codex provider fixture was not created')
  const originalPath = join(sessionDirectory, originalName)
  const records = readFileSync(originalPath, 'utf8')
    .trimEnd()
    .split('\n')
    .map(line => JSON.parse(line) as Record<string, unknown>)

  for (let index = 1; index < count; index++) {
    const sessionId = `watchtower-packaged-session-${index}`
    const clone = records.map(record => {
      if (record.type !== 'session_meta' || typeof record.payload !== 'object' || record.payload === null) return record
      return { ...record, payload: { ...record.payload, session_id: sessionId } }
    })
    const content = `${clone.map(record => JSON.stringify(record)).join('\n')}\n`
    writeFileSync(join(sessionDirectory, `rollout-burst-${String(index).padStart(4, '0')}.jsonl`), content)
  }
}

describe('production db-worker over official typed RPC', () => {
  let directory: string
  let entry: string

  beforeAll(async () => {
    directory = mkdtempSync(join(resolve('node_modules/.cache'), 'watchtower-worker-rpc-production-'))
    entry = join(directory, 'worker.mjs')
    await build({
      entryPoints: [resolve('src/workers/entry.ts')],
      outfile: entry,
      bundle: true,
      plugins: [externalDependencies],
      platform: 'node',
      format: 'esm',
    })
  })

  afterAll(() => {
    if (directory) rmSync(directory, { recursive: true, force: true })
  })

  it('scans real fixture data, applies config events before ACK, and closes its sole SQL worker gracefully', async () => {
    const profile = join(directory, 'successful-profile')
    const fixture = prepareProviderFixture(profile)
    const sessionCount = 128
    addCodexSessionBurst(profile, sessionCount)
    const init: DbWorkerData = {
      dbPath: join(profile, 'ledger.db'),
      dataDir: profile,
      cacheDir: join(profile, 'cache'),
    }
    let native: Worker | undefined
    let forcedTerminations = 0
    let exitCode: number | undefined
    const observed: string[] = []
    const client = new DbWorkerClient(init, entry, (path, data) => {
      native = new Worker(path, { workerData: data, env: fixture.env })
      native.on('exit', code => {
        exitCode = code
      })
      const terminate = native.terminate.bind(native)
      let termination: Promise<number> | undefined
      native.terminate = () => {
        if (!termination) {
          forcedTerminations++
          termination = terminate()
        }
        return termination
      }
      return native
    })
    client.onEvent(event => observed.push(event.event))
    try {
      await client.ready
      await expect(client.call({ tag: 'store:status', payload: undefined })).resolves.toEqual({ scanned: false })
      await expect(client.call({ tag: 'scan:start', payload: { provider: 'codex' } })).resolves.toMatchObject({
        ok: true,
      })
      expect(observed).toContain('store:changed')
      await expect(
        client.call({ tag: 'overview:query', payload: { scope: { period: 'all' } } }),
      ).resolves.not.toBeNull()
      await expect(client.call({ tag: 'store:views', payload: undefined })).resolves.toMatchObject({
        kpis: { totalSessions: sessionCount },
      })

      await expect(
        client.call({
          tag: 'models:setPrice',
          payload: { model: 'controlled-model', inputPricePerMillion: 0, outputPricePerMillion: 0 },
        }),
      ).resolves.toEqual({ ok: true })
      observed.push('write:ack')
      expect(observed.lastIndexOf('config:changed')).toBeLessThan(observed.indexOf('write:ack'))
      expect(observed).toContain('config:changed')
      await expect(client.call({ tag: 'models:getPriceOverrides', payload: undefined })).resolves.toEqual([
        { model: 'controlled-model', inputPricePerMillion: 0, outputPricePerMillion: 0 },
      ])
      await expect(
        client.call({ tag: 'store:session', payload: { sessionId: 'missing', sourceId: 0 } }),
      ).rejects.toBeDefined()
      await client.call({ tag: 'settings:clear', payload: undefined })
      expect(observed).toContain('ledger:reset')
      await expect(client.call({ tag: 'store:status', payload: undefined })).resolves.toEqual({ scanned: false })
      await client.shutdown()
      expect({ exitCode, forcedTerminations }).toEqual({ exitCode: 0, forcedTerminations: 0 })
      expect(native?.threadId).toBe(-1)
    } finally {
      await client.shutdown()
    }
  }, 20_000)

  it('ends its thread by itself while an aborted request still holds its connection', async () => {
    const profile = join(directory, 'stalled-network-profile')
    const fixture = prepareProviderFixture(profile)
    const sockets: Socket[] = []
    let connected: () => void = () => {}
    const requested = new Promise<void>(resolve => (connected = resolve))
    // Accepts connections and never answers, like a network that drops packets.
    const network = createServer(socket => {
      sockets.push(socket)
      socket.on('error', () => {})
      connected()
    })
    await new Promise<void>(resolve => network.listen(0, '127.0.0.1', resolve))
    const proxy = `http://127.0.0.1:${(network.address() as AddressInfo).port}`
    const env = { ...fixture.env, NODE_USE_ENV_PROXY: '1', HTTPS_PROXY: proxy, https_proxy: proxy, NO_PROXY: '' }
    let exitCode: number | undefined
    let forcedTerminations = 0
    const init: DbWorkerData = {
      dbPath: join(profile, 'ledger.db'),
      dataDir: profile,
      cacheDir: join(profile, 'cache'),
    }
    const client = new DbWorkerClient(init, entry, (path, data) => {
      const native = new Worker(path, { workerData: data, env })
      native.on('exit', code => {
        exitCode = code
      })
      const terminate = native.terminate.bind(native)
      native.terminate = () => {
        forcedTerminations++
        return terminate()
      }
      return native
    })
    try {
      await client.ready
      const refresh = client.call({ tag: 'pricing:refresh', payload: undefined }).catch(() => undefined)
      await requested
      await client.shutdown()
      await refresh
      expect({ exitCode, forcedTerminations }).toEqual({ exitCode: 0, forcedTerminations: 0 })
    } finally {
      await client.shutdown()
      for (const socket of sockets) socket.destroy()
      network.close()
    }
  }, 20_000)

  it('reports fatal ledger initialization once and never respawns it', async () => {
    const profile = join(directory, 'failed-profile')
    const fixture = prepareProviderFixture(profile)
    let spawns = 0
    const client = new DbWorkerClient({ dbPath: profile, dataDir: profile, cacheDir: profile }, entry, (path, data) => {
      spawns++
      return new Worker(path, { workerData: data, env: fixture.env })
    })
    try {
      await expect(client.ready).rejects.toMatchObject({ _tag: 'WorkerRpcError', code: 'database-unavailable' })
      await new Promise(resolve => setTimeout(resolve, 1_200))
      expect(spawns).toBe(1)
    } finally {
      await client.shutdown()
    }
  }, 15_000)
})
