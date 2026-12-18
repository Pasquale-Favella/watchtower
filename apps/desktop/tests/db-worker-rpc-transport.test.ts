import { mkdtemp, rm } from 'node:fs/promises'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { Worker } from 'node:worker_threads'

import { Client } from '@modelcontextprotocol/sdk/client/index.js'
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js'
import { WORKER_REQUEST_CAPACITY, type WorkerEvent, WorkerRpcError } from '@watchtower/shared/rpc/worker'
import { describe, expect, it } from '@watchtower/test-support/effect'
import { externalDependencies } from '@watchtower/test-support/esbuild'
import * as Effect from 'effect/Effect'
import * as Exit from 'effect/Exit'
import * as Fiber from 'effect/Fiber'
import * as Scope from 'effect/Scope'
import { build } from 'esbuild'
import { afterAll, beforeAll } from 'vitest'

import { DbWorkerClient } from '../src/platform/electron/workers/client.js'
import { openWorkerRpcTransport } from '../src/platform/electron/workers/rpc-transport.js'
import { acquireLedgerMcp } from '../src/platform/mcp/ledger-endpoint.js'
import { createLedgerMcpQueries } from '../src/platform/mcp/query-api.js'

let fixtureDir = ''
let runnerPath = ''

beforeAll(async () => {
  fixtureDir = await mkdtemp(join(process.cwd(), 'node_modules', '.watchtower-worker-rpc-'))
  runnerPath = join(fixtureDir, 'typed-runner.mjs')
  await build({
    entryPoints: [fileURLToPath(new URL('./fixtures/worker-rpc/typed-runner.ts', import.meta.url))],
    outfile: runnerPath,
    bundle: true,
    format: 'esm',
    platform: 'node',
    plugins: [externalDependencies],
    logLevel: 'silent',
  })
})

afterAll(async () => {
  if (fixtureDir) await rm(fixtureDir, { recursive: true, force: true })
})

interface Fixture {
  readonly worker: Worker
  readonly counters: Int32Array
}

/** A fixture worker owned by the test scope; its release terminates the thread. */
const makeFixture = (options: { readonly failReady?: boolean; readonly blockCommit?: boolean } = {}) =>
  Effect.acquireRelease(
    Effect.sync((): Fixture => {
      const counters = new Int32Array(new SharedArrayBuffer(Int32Array.BYTES_PER_ELEMENT))
      const worker = new Worker(runnerPath, {
        workerData: { counters: counters.buffer, ...options },
      })
      return { worker, counters }
    }),
    ({ worker }) => Effect.promise(() => worker.terminate()),
  )

/** Atomics.waitAsync (ES2024); the test tsconfig targets the ES2023 library. */
const waitAsync = (
  Atomics as typeof Atomics & {
    waitAsync(
      typedArray: Int32Array,
      index: number,
      value: number,
    ): { readonly async: false; readonly value: string } | { readonly async: true; readonly value: Promise<string> }
  }
).waitAsync

/** Waits until the fixture's counter reads `expected`; the fixture notifies on every change. */
const awaitCounter = (counter: Int32Array, expected: number) =>
  Effect.promise(async () => {
    for (let current = Atomics.load(counter, 0); current !== expected; current = Atomics.load(counter, 0)) {
      const waited = waitAsync(counter, 0, current)
      if (waited.async) await waited.value
    }
  })

const awaitExit = (worker: Worker) =>
  Effect.callback<undefined>(resume => {
    if (worker.threadId === -1) return resume(Effect.succeed(undefined))
    worker.once('exit', () => resume(Effect.succeed(undefined)))
  })

describe('supervisor-owned worker RPC transport', () => {
  it.live(
    'interrupts an admitted ledger query in the worker when its MCP endpoint closes',
    () =>
      Effect.gen(function* () {
        const counters = new Int32Array(new SharedArrayBuffer(Int32Array.BYTES_PER_ELEMENT))
        const worker = new DbWorkerClient(
          { dbPath: 'unused', dataDir: fixtureDir, cacheDir: fixtureDir },
          runnerPath,
          (script, data) => new Worker(script, { workerData: { ...data, counters: counters.buffer } }),
        )
        yield* Effect.addFinalizer(() => Effect.promise(() => worker.shutdown()))
        const client = new Client({ name: 'ledger-cancellation-test', version: '1.0.0' })
        yield* Effect.addFinalizer(() => Effect.promise(() => client.close()))
        const endpointScope = yield* Scope.make()
        yield* Effect.addFinalizer(() => Scope.close(endpointScope, Exit.void))

        yield* Effect.promise(() => worker.ready)
        const endpoint = yield* acquireLedgerMcp(createLedgerMcpQueries(worker), Effect.runPromise).pipe(
          Scope.provide(endpointScope),
        )
        yield* Effect.promise(() =>
          client.connect(
            new StreamableHTTPClientTransport(new URL(endpoint.url), {
              requestInit: { headers: { Authorization: `Bearer ${endpoint.token}` } },
            }),
          ),
        )
        const pending = client.callTool({ name: 'ledger_scope' })
        void pending.catch(() => {})
        yield* awaitCounter(counters, 1)

        yield* Scope.close(endpointScope, Exit.void)
        yield* awaitCounter(counters, 2)
        expect(yield* Effect.promise(() => worker.call({ tag: 'scan:active', payload: undefined }))).toBe(false)
      }),
    10_000,
  )

  it.live(
    'waits for the event subscription barrier and applies event watermarks before returning unary results',
    () =>
      Effect.gen(function* () {
        const fixture = yield* makeFixture()
        const events: Array<WorkerEvent> = []
        const transportScope = yield* Scope.make()
        const transport = yield* openWorkerRpcTransport(fixture.worker, {
          onEvent: event => events.push(event),
          onFailure: () => {},
        }).pipe(Scope.provide(transportScope))

        yield* transport.ready
        expect(events).toEqual([])

        let applied = false
        const result = yield* transport.client['models:addAlias']({
          model: 'friendly-name',
          aliasOf: 'provider/model',
        }).pipe(Effect.tap(() => Effect.sync(() => (applied = events.some(event => event.event === 'config:changed')))))
        expect(result).toEqual({ ok: true })
        expect(applied).toBe(true)
        expect(events).toEqual([{ event: 'config:changed' }])

        yield* Effect.ignore(transport.client['worker:shutdown'](undefined))
        // Closing the transport closes the protocol, which ends the thread.
        yield* Scope.close(transportScope, Exit.void)
        yield* awaitExit(fixture.worker)
      }),
    10_000,
  )

  it.live(
    'keeps a pending committed command failed after disconnect without replaying it',
    () =>
      Effect.gen(function* () {
        const fixture = yield* makeFixture({ blockCommit: true })
        const failures: Array<WorkerRpcError> = []
        const transportScope = yield* Scope.make()
        const transport = yield* openWorkerRpcTransport(fixture.worker, {
          onEvent: () => {},
          onFailure: error => failures.push(error),
        }).pipe(Scope.provide(transportScope))
        yield* transport.ready

        const pending = yield* Effect.forkChild(
          Effect.exit(transport.client['models:addAlias']({ model: 'friendly-name', aliasOf: 'provider/model' })),
        )
        yield* awaitCounter(fixture.counters, 1)
        yield* Effect.promise(() => fixture.worker.terminate())
        yield* awaitExit(fixture.worker)

        expect(Exit.isFailure(yield* Fiber.join(pending))).toBe(true)
        // Closing the failed generation reports nothing more and replays nothing.
        yield* Scope.close(transportScope, Exit.void)
        expect(Atomics.load(fixture.counters, 0)).toBe(1)
        expect(failures).toHaveLength(1)
        expect(failures[0]).toBeInstanceOf(WorkerRpcError)
        expect(failures[0]?.code).toBe('unavailable')
      }),
    10_000,
  )

  it.live(
    'preserves a specific readiness error while its event consumer is interrupted',
    () =>
      Effect.gen(function* () {
        const fixture = yield* makeFixture({ failReady: true })
        const failures: Array<WorkerRpcError> = []
        const transportScope = yield* Scope.make()
        const transport = yield* openWorkerRpcTransport(fixture.worker, {
          onEvent: () => {},
          onFailure: error => failures.push(error),
        }).pipe(Scope.provide(transportScope))

        const error = yield* Effect.flip(transport.ready)
        expect(error).toMatchObject({ _tag: 'WorkerRpcError', code: 'unsupported-schema-version' })
        expect(failures).toHaveLength(1)
        expect(failures[0]?.code).toBe('unsupported-schema-version')

        yield* Scope.close(transportScope, Exit.void)
        yield* awaitExit(fixture.worker)
      }),
    10_000,
  )

  it.live(
    'keeps abort and shutdown control calls available at the ordinary request limit',
    () =>
      Effect.gen(function* () {
        const fixture = yield* makeFixture({ blockCommit: true })
        const transport = yield* openWorkerRpcTransport(fixture.worker, {
          onEvent: () => {},
          onFailure: () => {},
        })
        yield* transport.ready

        const pending = yield* Effect.forEach(
          Array.from({ length: WORKER_REQUEST_CAPACITY }, (_, index) => index),
          index =>
            Effect.forkChild(
              transport.client['models:addAlias']({ model: `name-${index}`, aliasOf: `provider/model-${index}` }),
            ),
        )
        yield* awaitCounter(fixture.counters, WORKER_REQUEST_CAPACITY)

        expect(yield* transport.client['scan:abort'](undefined)).toBeNull()
        expect(yield* transport.client['worker:shutdown'](undefined)).toBeNull()
        expect(Atomics.load(fixture.counters, 0)).toBe(WORKER_REQUEST_CAPACITY)
        yield* Fiber.interruptAll(pending)
      }),
    15_000,
  )
})
