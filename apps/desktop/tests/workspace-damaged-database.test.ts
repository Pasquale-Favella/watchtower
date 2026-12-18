import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { join, resolve } from 'node:path'
import { Worker } from 'node:worker_threads'

import { WorkspaceRpcError } from '@watchtower/shared/rpc/workspace'
import {
  DAMAGED_DATABASE_RECOVERY,
  damagedDatabaseMessage,
  damagedDatabaseSchema,
} from '@watchtower/shared/schemas/damaged-database'
import { WORKSPACE_DATABASE_DAMAGED } from '@watchtower/shared/schemas/workspace-store'
import { describe, expect, it } from '@watchtower/test-support/effect'
import { externalDependencies } from '@watchtower/test-support/esbuild'
import * as Context from 'effect/Context'
import * as Effect from 'effect/Effect'
import * as Layer from 'effect/Layer'
import * as Schema from 'effect/Schema'
import * as SubscriptionRef from 'effect/SubscriptionRef'
import { build } from 'esbuild'
import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { afterAll, beforeAll } from 'vitest'

import {
  WorkspaceWorkerSupervisor,
  WorkspaceWorkerSupervisorLive,
} from '@/platform/electron/main/workspace/supervisor.js'
import { DamagedDatabasePanel } from '@/renderer/components/blocks/DamagedDatabasePanel'

// Not SQLite's 16-byte header, so every read of the file fails with SQLITE_NOTADB.
const garbage = 'this is not a sqlite database\n'.repeat(256)

let directory = ''
let workerPath = ''

beforeAll(async () => {
  const cache = resolve('node_modules/.cache')
  await mkdir(cache, { recursive: true })
  directory = await mkdtemp(join(cache, 'workspace-damaged-'))
  workerPath = join(directory, 'workspace-worker.mjs')
  await build({
    entryPoints: [resolve('src/platform/electron/workers/workspace/entry.ts')],
    outfile: workerPath,
    bundle: true,
    plugins: [externalDependencies],
    platform: 'node',
    format: 'esm',
    logLevel: 'silent',
  })
})
afterAll(async () => {
  if (directory) await rm(directory, { recursive: true, force: true })
})

describe('a damaged workspace database', () => {
  it.live(
    'reaches the supervisor as a typed database-damaged failure, with one worker and no retry',
    () =>
      Effect.gen(function* () {
        const filename = join(directory, 'damaged.db')
        yield* Effect.promise(() => writeFile(filename, garbage))
        const workers: Array<Worker> = []
        const context = yield* Layer.build(
          WorkspaceWorkerSupervisorLive({
            filename,
            workerPath,
            maxReplacements: 3,
            restartBackoffMs: 20,
            workerFactory: (path, data) => {
              const worker = new Worker(path, { workerData: data })
              workers.push(worker)
              return worker
            },
          }),
        )
        const supervisor = Context.get(context, WorkspaceWorkerSupervisor)

        expect(yield* SubscriptionRef.get(supervisor.status)).toEqual({
          state: 'unavailable',
          lastFailure: WORKSPACE_DATABASE_DAMAGED,
          damaged: true,
        })
        expect(workers).toHaveLength(1)
        const error = yield* Effect.flip(supervisor.store.pageEvents(0, 10))
        expect(error).toMatchObject({
          _tag: 'WorkspaceStoreError',
          code: 'database-damaged',
          message: WORKSPACE_DATABASE_DAMAGED,
        })
        // The file is left exactly as it was: recovery is the user's call.
        expect(yield* Effect.promise(() => readFile(filename, 'utf8'))).toBe(garbage)
      }),
    20_000,
  )

  it.effect('crosses the workspace RPC boundary as its own code with a fixed message', () =>
    Effect.sync(() => {
      expect(WorkspaceRpcError.of('database-damaged')).toMatchObject({
        code: 'database-damaged',
        message: WORKSPACE_DATABASE_DAMAGED,
      })
    }),
  )
})

describe('DamagedDatabasePanel', () => {
  it.effect('names the workspace store, the recovery steps and a copyable path', () =>
    Effect.sync(() => {
      const filename = 'C:\\Users\\someone\\AppData\\Roaming\\Watchtower\\workspace\\workspace.db'
      const workspace = renderToStaticMarkup(
        createElement(DamagedDatabasePanel, { damaged: { store: 'workspace', filename } }),
      )
      expect(workspace).toContain('role="alert"')
      expect(workspace).toContain('The workspace database is damaged and cannot be opened.')
      expect(workspace).toContain(DAMAGED_DATABASE_RECOVERY)
      expect(workspace).toContain(filename)
      expect(workspace).toContain('aria-label="Copy database file path"')

      // The panel and its wire schema carry only the workspace store; a damaged ledger has its own degraded mode.
      expect(Schema.is(damagedDatabaseSchema)({ store: 'ledger', filename: '/data/ledger.db' })).toBe(false)
      expect(Schema.is(damagedDatabaseSchema)({ store: 'workspace', filename })).toBe(true)
      expect(damagedDatabaseMessage({ store: 'ledger', filename: '/data/ledger.db' })).toContain('/data/ledger.db')
    }),
  )
})
