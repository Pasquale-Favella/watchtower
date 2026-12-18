import { mkdirSync, mkdtempSync, rmSync } from 'node:fs'
import { join } from 'node:path'
import { Worker } from 'node:worker_threads'

import { dashboardViewsSchema } from '@watchtower/shared/schemas/views'
import { externalDependencies } from '@watchtower/test-support/esbuild'
import * as Schema from 'effect/Schema'
import { build } from 'esbuild'
import { describe, expect, it, vi } from 'vitest'

import { DbWorkerClient, type DbWorkerPort } from '../src/platform/electron/workers/client.js'
import type { DbWorkerData, DbWorkerEvent } from '../src/platform/electron/workers/protocol.js'

const isReadOrderingMarker = (event: DbWorkerEvent): boolean =>
  event.event === 'scan:progress' &&
  typeof event.progress === 'object' &&
  event.progress !== null &&
  'provider' in event.progress &&
  event.progress.provider === 'native-read-ordering'

describe('native read ordering evidence', () => {
  it('records a real same-scope read coalesced across a config write', async () => {
    const cacheRoot = join(process.cwd(), 'node_modules', '.cache')
    mkdirSync(cacheRoot, { recursive: true })
    const directory = mkdtempSync(join(cacheRoot, 'watchtower-native-read-ordering-'))
    const workerPath = join(directory, 'native-read-ordering-worker.mjs')
    const init: DbWorkerData = {
      dbPath: join(directory, 'ledger.db'),
      dataDir: directory,
      cacheDir: join(directory, 'cache'),
    }

    const events: DbWorkerEvent[] = []
    let worker: Worker | undefined
    let client: DbWorkerClient | undefined

    try {
      await build({
        absWorkingDir: process.cwd(),
        entryPoints: [join(process.cwd(), 'tests/fixtures/native-read-ordering-worker.ts')],
        outfile: workerPath,
        bundle: true,
        plugins: [externalDependencies],
        platform: 'node',
        format: 'esm',
      })

      worker = new Worker(workerPath, { workerData: init })
      client = new DbWorkerClient(init, workerPath, () => worker as unknown as DbWorkerPort)
      client.onEvent(event => events.push(event))
      await client.ready

      const firstRead = client.call({ tag: 'store:views', payload: undefined })
      await vi.waitFor(() => expect(events.some(isReadOrderingMarker)).toBe(true))
      const snapshotEvent = events.find(isReadOrderingMarker)
      expect(snapshotEvent).toBeDefined()
      const snapshotEventIndex = events.indexOf(snapshotEvent!)
      expect(snapshotEvent?.event).toBe('scan:progress')

      const configWrite = client.call({
        tag: 'models:setPrice',
        payload: { model: 'demo-model', inputPricePerMillion: 10, outputPricePerMillion: 20 },
      })
      await expect(configWrite).resolves.toEqual({ ok: true })
      const configEventIndex = events.findIndex(event => event.event === 'config:changed')
      expect(configEventIndex).toBeGreaterThanOrEqual(0)

      const repeatedRead = client.call({ tag: 'store:views', payload: undefined })
      expect(repeatedRead).toBe(firstRead)
      const refreshedPayload = await repeatedRead

      const refreshedViews = Schema.decodeUnknownSync(dashboardViewsSchema)(refreshedPayload)
      expect(refreshedViews.byModel).toContainEqual(expect.objectContaining({ name: 'demo-model' }))
      expect(events.filter(event => event.event === 'config:changed')).toHaveLength(1)
      expect(configEventIndex).toBeGreaterThan(snapshotEventIndex)
    } finally {
      if (client) await client.shutdown()
      else if (worker) await worker.terminate()
      rmSync(directory, { recursive: true, force: true })
    }
  }, 20_000)
})
