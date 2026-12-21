import { existsSync } from 'node:fs'
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { join, resolve } from 'node:path'
import { DatabaseSync } from 'node:sqlite'

import * as NodeFileSystem from '@effect/platform-node/NodeFileSystem'
import { WorkerRpcError } from '@watchtower/shared/rpc/worker'
import { describeLedgerRebuild, LedgerUnavailable } from '@watchtower/shared/schemas/ledger-status'
import { describe, expect, it } from '@watchtower/test-support/effect'
import { externalDependencies } from '@watchtower/test-support/esbuild'
import * as Context from 'effect/Context'
import * as Effect from 'effect/Effect'
import * as Fiber from 'effect/Fiber'
import * as Layer from 'effect/Layer'
import * as Stream from 'effect/Stream'
import * as SubscriptionRef from 'effect/SubscriptionRef'
import { build } from 'esbuild'
import { afterAll, beforeAll } from 'vitest'

import { type LedgerCarryOver, readLedgerCarryOver } from '@/platform/electron/main/ledger-carry-over.js'
import {
  ledgerUnavailableCause,
  LedgerWorker,
  type LedgerWorkerClient,
  type LedgerWorkerOptions,
} from '@/platform/electron/main/ledger-worker.js'
import { LifecycleEvents, type LifecycleTopicEvent } from '@/platform/electron/main/lifecycle-events.js'
import {
  WorkspaceWorkerSupervisor,
  WorkspaceWorkerSupervisorLive,
} from '@/platform/electron/main/workspace/supervisor.js'
import { DbWorkerClient } from '@/platform/electron/workers/client.js'
import { makeDbWorkerRpc } from '@/platform/electron/workers/db-worker.js'
import type { DbWorkerCall } from '@/platform/electron/workers/rpc-operations.js'

// Not SQLite's 16-byte header, so every read of the file fails with SQLITE_NOTADB.
const garbage = 'this is not a sqlite database\n'.repeat(256)

let directory = ''
let dbWorkerPath = ''
let workspaceWorkerPath = ''

beforeAll(async () => {
  const cache = resolve('node_modules/.cache')
  await mkdir(cache, { recursive: true })
  directory = await mkdtemp(join(cache, 'ledger-damaged-'))
  dbWorkerPath = join(directory, 'db-worker.mjs')
  workspaceWorkerPath = join(directory, 'workspace-worker.mjs')
  const bundle = (entry: string, outfile: string) =>
    build({
      entryPoints: [resolve(entry)],
      outfile,
      bundle: true,
      plugins: [externalDependencies],
      platform: 'node',
      format: 'esm',
      logLevel: 'silent',
    })
  await Promise.all([
    bundle('src/platform/electron/workers/entry.ts', dbWorkerPath),
    bundle('src/platform/electron/workers/workspace/entry.ts', workspaceWorkerPath),
  ])
}, 60_000)
afterAll(async () => {
  if (directory) await rm(directory, { recursive: true, force: true })
})

const profile = (name: string) =>
  Effect.promise(async () => {
    const dir = join(directory, name)
    await mkdir(dir, { recursive: true })
    return dir
  })

/** Builds the ledger owner over `spawn`; returns it and every lifecycle event it publishes. */
const ledgerOwner = <R>(options: LedgerWorkerOptions<R>) =>
  Effect.gen(function* () {
    const context = yield* Layer.build(
      LedgerWorker.layer(options).pipe(Layer.provideMerge(LifecycleEvents.layer), Layer.provide(NodeFileSystem.layer)),
    )
    const published: Array<LifecycleTopicEvent> = []
    yield* Context.get(context, LifecycleEvents).events.pipe(
      Stream.runForEach(event => Effect.sync(() => published.push(event))),
      Effect.forkScoped({ startImmediately: true }),
    )
    return { ledger: Context.get(context, LedgerWorker), published }
  })

const damagedBoot = () =>
  new WorkerRpcError({ code: 'database-damaged', message: 'The database worker operation failed.' })

/** A worker client whose handshake settles as given and whose calls are recorded and answered by `answer`. */
function fakeWorker(ready: 'ok' | 'damaged' | 'failed', answer: (call: DbWorkerCall) => unknown = () => null) {
  const calls: Array<DbWorkerCall> = []
  let shutdowns = 0
  const readyPromise =
    ready === 'ok'
      ? Promise.resolve()
      : Promise.reject(ready === 'damaged' ? damagedBoot() : new Error('controlled boot failure'))
  readyPromise.catch(() => undefined)
  const call = (request: DbWorkerCall) => {
    calls.push(request)
    return readyPromise.then(() => answer(request))
  }
  const client = {
    ready: readyPromise,
    call,
    callRead: call,
    rpc: makeDbWorkerRpc(call),
    shutdownEffect: () =>
      Effect.sync(() => {
        shutdowns += 1
      }),
  } as unknown as LedgerWorkerClient
  return { client, calls, shutdowns: () => shutdowns }
}

const readableCarryOver: LedgerCarryOver = {
  modelAliases: [{ model: 'my-model', aliasOf: 'claude-sonnet-4' }],
  priceOverrides: [{ model: 'my-model', inputPricePerMillion: 1, outputPricePerMillion: 2 }],
  displayCurrency: 'EUR',
  refreshCadence: null,
  skillDismissals: undefined,
  ledgerMcpStartup: 'at-launch',
}

describe('LedgerWorker over a damaged ledger', () => {
  it.effect('reports damaged, refuses ledger calls with LedgerUnavailable, and never respawns on its own', () =>
    Effect.gen(function* () {
      const dir = yield* profile('fake-damaged')
      const filename = join(dir, 'ledger.db')
      const spawned: Array<ReturnType<typeof fakeWorker>> = []
      const { ledger } = yield* ledgerOwner({
        filename,
        spawn: Effect.sync(() => {
          const worker = fakeWorker('damaged')
          spawned.push(worker)
          return worker.client
        }),
      })
      const client = yield* ledger.start
      const ready = yield* Effect.flip(ledger.awaitReady)

      expect(ready).toBeInstanceOf(LedgerUnavailable)
      expect(ready).toMatchObject({ state: 'damaged' })
      expect(yield* ledger.status).toEqual({ _tag: 'damaged', filename, reason: 'corrupt' })
      const refused = yield* Effect.flip(client.rpc['store:status']())
      expect(ledgerUnavailableCause(refused)).toMatchObject({ _tag: 'LedgerUnavailable', state: 'damaged' })
      yield* Effect.promise(() =>
        expect(client.call({ tag: 'scan:active', payload: undefined })).rejects.toBeInstanceOf(LedgerUnavailable),
      )
      expect(spawned).toHaveLength(1)
    }),
  )

  it.effect(
    'rebuild moves the file and its sidecars aside, opens a new ledger, carries settings over and rescans',
    () =>
      Effect.gen(function* () {
        const dir = yield* profile('fake-rebuild')
        const filename = join(dir, 'ledger.db')
        yield* Effect.promise(() =>
          Promise.all([
            writeFile(filename, garbage),
            writeFile(filename + '-wal', 'wal'),
            writeFile(filename + '-shm', 'shm'),
          ]),
        )
        const spawned: Array<ReturnType<typeof fakeWorker>> = []
        const read: Array<string> = []
        const { ledger, published } = yield* ledgerOwner({
          filename,
          spawn: Effect.sync(() => {
            const worker = fakeWorker(spawned.length === 0 ? 'damaged' : 'ok')
            spawned.push(worker)
            return worker.client
          }),
          readCarryOver: backup =>
            Effect.sync(() => {
              read.push(backup)
              return readableCarryOver
            }),
        })
        const client = yield* ledger.start
        yield* Effect.ignore(ledger.awaitReady)
        const statuses = yield* ledger.statusChanges.pipe(
          Stream.take(3),
          Stream.runCollect,
          Effect.forkChild({ startImmediately: true }),
        )

        const result = yield* ledger.rebuild

        // TestClock starts at the epoch, so the stamp is fixed.
        const backup = `${filename}.damaged-19700101T000000Z`
        expect(result.backupFilename).toBe(backup)
        expect(read).toEqual([backup])
        expect(yield* Effect.promise(() => readFile(backup, 'utf8'))).toBe(garbage)
        expect(yield* Effect.promise(() => readFile(backup + '-wal', 'utf8'))).toBe('wal')
        expect(yield* Effect.promise(() => readFile(backup + '-shm', 'utf8'))).toBe('shm')
        expect([filename, filename + '-wal', filename + '-shm'].some(existsSync)).toBe(false)

        expect(spawned).toHaveLength(2)
        expect(spawned[0]?.shutdowns()).toBe(1)
        expect(spawned[1]?.calls.map(call => call.tag)).toEqual([
          'models:addAlias',
          'models:setPrice',
          'currency:set',
          'ledger-mcp:startup:set',
          'scan:start',
        ])
        expect(spawned[1]?.calls[2]?.payload).toEqual({ code: 'EUR' })
        expect(result.carryOver).toEqual([
          { data: 'model-aliases', outcome: 'carried' },
          { data: 'price-overrides', outcome: 'carried' },
          { data: 'display-currency', outcome: 'carried' },
          { data: 'refresh-cadence', outcome: 'empty' },
          { data: 'skill-dismissals', outcome: 'unreadable' },
          { data: 'ledger-mcp-startup', outcome: 'carried' },
        ])
        expect(describeLedgerRebuild(result)).toContain('Could not carry over: Dismissed skill suggestions.')

        expect(yield* ledger.status).toEqual({ _tag: 'ready' })
        expect(Array.from(yield* Fiber.join(statuses)).map(status => status._tag)).toEqual([
          'damaged',
          'rebuilding',
          'ready',
        ])
        expect(published).toContainEqual({ _tag: 'WorkerReplaced' })
        // The stable client now reaches the new worker.
        expect(yield* client.rpc['scan:active']()).toBeNull()
      }),
  )

  it.effect('a rebuild whose new worker cannot start leaves the ledger damaged, with the file kept aside', () =>
    Effect.gen(function* () {
      const dir = yield* profile('fake-restart-failed')
      const filename = join(dir, 'ledger.db')
      yield* Effect.promise(() => writeFile(filename, garbage))
      let spawns = 0
      const { ledger } = yield* ledgerOwner({
        filename,
        spawn: Effect.sync(() => fakeWorker(spawns++ === 0 ? 'damaged' : 'failed').client),
        readCarryOver: () => Effect.succeed(readableCarryOver),
      })
      yield* ledger.start
      yield* Effect.ignore(ledger.awaitReady)

      const error = yield* Effect.flip(ledger.rebuild)

      expect(error).toMatchObject({ _tag: 'LedgerRebuildError', code: 'restart-failed' })
      expect(yield* ledger.status).toEqual({ _tag: 'damaged', filename, reason: 'rebuild-failed' })
      expect(existsSync(`${filename}.damaged-19700101T000000Z`)).toBe(true)
    }),
  )

  it.effect('refuses to rebuild a ledger that is not damaged', () =>
    Effect.gen(function* () {
      const dir = yield* profile('fake-ready')
      const { ledger } = yield* ledgerOwner({
        filename: join(dir, 'ledger.db'),
        spawn: Effect.sync(() => fakeWorker('ok').client),
      })
      yield* ledger.start
      yield* ledger.awaitReady

      expect(yield* Effect.flip(ledger.rebuild)).toMatchObject({ code: 'not-damaged' })
      expect(yield* ledger.status).toEqual({ _tag: 'ready' })
    }),
  )
})

describe('readLedgerCarryOver', () => {
  it.effect('reads the ledger-only settings table by table, and reports a table it cannot read', () =>
    Effect.gen(function* () {
      const dir = yield* profile('carry-over')
      const filename = join(dir, 'old-ledger.db')
      const db = new DatabaseSync(filename)
      db.exec(`
        CREATE TABLE model_alias (model TEXT, alias_of TEXT);
        INSERT INTO model_alias VALUES ('my-model', 'claude-sonnet-4');
        CREATE TABLE price_override (model TEXT, input_price_per_million REAL, output_price_per_million REAL);
        CREATE TABLE display_currency_config (id INTEGER, code TEXT);
        INSERT INTO display_currency_config VALUES (1, 'EUR');
        CREATE TABLE refresh_cadence_config (id INTEGER, value TEXT);
        CREATE TABLE skills_dismissal_config (source TEXT, name TEXT, reason TEXT);
      `)
      db.close()

      expect(yield* readLedgerCarryOver(filename)).toEqual({
        modelAliases: [{ model: 'my-model', aliasOf: 'claude-sonnet-4' }],
        priceOverrides: [],
        displayCurrency: 'EUR',
        refreshCadence: null,
        skillDismissals: [],
        // No ledger_mcp_config table: unreadable, not empty.
        ledgerMcpStartup: undefined,
      })
      const unreadable = yield* readLedgerCarryOver(join(dir, 'missing.db'))
      expect(Object.values(unreadable).every(value => value === undefined)).toBe(true)
    }),
  )
})

describe('startup with a damaged ledger.db (real workers)', () => {
  it.live(
    'leaves the workspace working, reports the ledger damaged, and a rebuild brings it back to ready',
    () =>
      Effect.gen(function* () {
        const dir = yield* profile('real')
        const filename = join(dir, 'ledger.db')
        yield* Effect.promise(() => writeFile(filename, garbage))
        let requestScan: (tag: string) => void = () => undefined
        const scanRequested = new Promise<string>(resolve => {
          requestScan = resolve
        })
        const { ledger, published } = yield* ledgerOwner({
          filename,
          // The real worker, except that the rescan after a rebuild is recorded instead of reading this machine's
          // session files.
          spawn: Effect.map(
            DbWorkerClient.make({ dbPath: filename, dataDir: dir, cacheDir: join(dir, 'cache') }, dbWorkerPath),
            (worker): LedgerWorkerClient => {
              const call: LedgerWorkerClient['call'] = request => {
                if (request.tag !== 'scan:start') return worker.call(request)
                requestScan(request.tag)
                return Promise.reject(new Error('scan skipped in this test'))
              }
              return {
                ready: worker.ready,
                call,
                callRead: (request, signal) => worker.callRead(request, signal),
                rpc: makeDbWorkerRpc(call),
                shutdownEffect: timeout => worker.shutdownEffect(timeout),
              }
            },
          ),
        })
        const workspace = Context.get(
          yield* Layer.build(
            WorkspaceWorkerSupervisorLive({
              filename: join(dir, 'workspace.db'),
              workerPath: workspaceWorkerPath,
              maxReplacements: 0,
              restartBackoffMs: 20,
            }),
          ),
          WorkspaceWorkerSupervisor,
        )
        const client = yield* ledger.start

        expect(yield* Effect.flip(ledger.awaitReady)).toBeInstanceOf(LedgerUnavailable)
        expect(yield* ledger.status).toEqual({ _tag: 'damaged', filename, reason: 'corrupt' })
        expect(ledgerUnavailableCause(yield* Effect.flip(client.rpc['store:status']()))).toBeInstanceOf(
          LedgerUnavailable,
        )
        expect(yield* SubscriptionRef.get(workspace.status)).toEqual({ state: 'ready', lastFailure: null })
        expect(yield* workspace.store.pageEvents(0, 10)).toBeDefined()

        const result = yield* ledger.rebuild

        expect(yield* ledger.status).toEqual({ _tag: 'ready' })
        expect(yield* Effect.promise(() => readFile(result.backupFilename, 'utf8'))).toBe(garbage)
        expect(result.backupFilename).toMatch(/ledger\.db\.damaged-\d{8}T\d{6}Z$/)
        // The damaged file held nothing readable to carry over.
        expect(result.carryOver.every(item => item.outcome === 'unreadable')).toBe(true)
        expect(yield* client.rpc['store:status']()).toMatchObject({ scanned: false })
        expect(published).toContainEqual({ _tag: 'WorkerReplaced' })
        expect(yield* Effect.promise(() => scanRequested)).toBe('scan:start')
      }).pipe(Effect.scoped),
    60_000,
  )
})
