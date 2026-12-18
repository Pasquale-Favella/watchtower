import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import * as NodeFileSystem from '@effect/platform-node/NodeFileSystem'
import { Client } from '@modelcontextprotocol/sdk/client/index.js'
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js'
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js'
import { CallToolResultSchema } from '@modelcontextprotocol/sdk/types.js'
import { WorkerRpcError } from '@watchtower/shared/rpc/worker'
import {
  LEDGER_DAMAGED_MESSAGE,
  LEDGER_REBUILDING_MESSAGE,
  LedgerUnavailable,
} from '@watchtower/shared/schemas/ledger-status'
import { describe, expect, it } from '@watchtower/test-support/effect'
import * as Context from 'effect/Context'
import * as Effect from 'effect/Effect'
import * as Fiber from 'effect/Fiber'
import * as FiberSet from 'effect/FiberSet'
import * as Layer from 'effect/Layer'
import * as Logger from 'effect/Logger'
import * as Stream from 'effect/Stream'

import { LedgerWorker, type LedgerWorkerClient } from '../src/platform/electron/main/ledger-worker.js'
import { LifecycleEvents } from '../src/platform/electron/main/lifecycle-events.js'
import { DbWorkerRequestError, makeDbWorkerRpc } from '../src/platform/electron/workers/db-worker.js'
import type { DbWorkerCall } from '../src/platform/electron/workers/rpc-operations.js'
import { bearerHeaderValue } from '../src/platform/mcp/auth.js'
import { acquireLedgerMcp, type LedgerMcpEndpoint } from '../src/platform/mcp/ledger-endpoint.js'
import { createLedgerMcpQueries, type LedgerMcpQueries } from '../src/platform/mcp/query-api.js'
import { createLedgerMcpServer } from '../src/platform/mcp/server.js'

const scopeAnswer = { calls: 3, sessions: 2 }

/** A worker client whose handshake settles when `ready` settles; every call answers after it. */
function fakeWorker(ready: Promise<void>): LedgerWorkerClient {
  ready.catch(() => undefined)
  const call = (request: DbWorkerCall) => ready.then(() => (request.tag === 'ledger-mcp:scope' ? scopeAnswer : null))
  return {
    ready,
    call,
    callRead: call,
    rpc: makeDbWorkerRpc(call),
    shutdownEffect: () => Effect.void,
  } as unknown as LedgerWorkerClient
}

const damagedBoot = () =>
  Promise.reject(new WorkerRpcError({ code: 'database-damaged', message: 'The database worker operation failed.' }))

/** Calls one tool over a fresh Streamable HTTP client, as a coding agent does on every request. */
const callTool = (endpoint: LedgerMcpEndpoint, name: string) =>
  Effect.promise(async () => {
    const client = new Client({ name: 'ledger-mcp-unavailable-test', version: '1.0.0' }, { capabilities: {} })
    await client.connect(
      new StreamableHTTPClientTransport(new URL(endpoint.url), {
        requestInit: { headers: { authorization: bearerHeaderValue(endpoint.token) } },
      }),
    )
    try {
      const result = CallToolResultSchema.parse(await client.callTool({ name, arguments: {} }))
      const [first] = result.content
      return { isError: result.isError === true, text: first?.type === 'text' ? first.text : '' }
    } finally {
      await client.close()
    }
  })

describe('ledger MCP tools while the ledger is damaged or rebuilding', () => {
  it.effect('answer a readable tool error, log nothing, and work again after a rebuild on the same endpoint', () =>
    Effect.gen(function* () {
      const dir = yield* Effect.acquireRelease(
        Effect.promise(() => mkdtemp(join(tmpdir(), 'watchtower-ledger-mcp-unavailable-'))),
        path => Effect.promise(() => rm(path, { recursive: true, force: true })),
      )
      const filename = join(dir, 'ledger.db')
      yield* Effect.promise(() => writeFile(filename, 'not a sqlite database'))

      let openRebuilt: () => void = () => undefined
      const rebuiltReady = new Promise<void>(resolve => {
        openRebuilt = resolve
      })
      let spawns = 0
      const context = yield* Layer.build(
        LedgerWorker.layer({
          filename,
          spawn: Effect.sync(() => fakeWorker(spawns++ === 0 ? damagedBoot() : rebuiltReady)),
          readCarryOver: () =>
            Effect.succeed({
              modelAliases: undefined,
              priceOverrides: undefined,
              displayCurrency: undefined,
              refreshCadence: undefined,
              skillDismissals: undefined,
              ledgerMcpStartup: undefined,
            }),
        }).pipe(Layer.provide(LifecycleEvents.layer), Layer.provide(NodeFileSystem.layer)),
      )
      const ledger = Context.get(context, LedgerWorker)
      const client = yield* ledger.start
      yield* Effect.ignore(ledger.awaitReady)

      const logged: unknown[] = []
      const capture = Logger.make<unknown, undefined>(options => {
        logged.push(options.message)
      })
      const runRequest = yield* FiberSet.makeRuntimePromise()
      // One endpoint for the whole test: the MCP server is never restarted.
      const endpoint = yield* acquireLedgerMcp(createLedgerMcpQueries(client), request =>
        runRequest(request.pipe(Effect.provide(Logger.layer([capture])))),
      )

      const damaged = yield* callTool(endpoint, 'ledger_scope')
      expect(damaged).toEqual({ isError: true, text: `${LEDGER_DAMAGED_MESSAGE} Open Watchtower to rebuild it.` })

      const rebuilding = yield* ledger.statusChanges.pipe(
        Stream.filter(status => status._tag === 'rebuilding'),
        Stream.take(1),
        Stream.runDrain,
        Effect.forkChild({ startImmediately: true }),
      )
      const rebuild = yield* Effect.forkChild(ledger.rebuild, { startImmediately: true })
      yield* Fiber.join(rebuilding)
      const duringRebuild = yield* callTool(endpoint, 'ledger_overview')
      expect(duringRebuild).toEqual({
        isError: true,
        text: `${LEDGER_REBUILDING_MESSAGE} Try again once the rebuild in Watchtower finishes.`,
      })

      openRebuilt()
      yield* Fiber.join(rebuild)
      expect(yield* ledger.status).toEqual({ _tag: 'ready' })
      const ready = yield* callTool(endpoint, 'ledger_scope')
      expect(ready.isError).toBe(false)
      expect(JSON.parse(ready.text)).toEqual(scopeAnswer)

      // A refused read is an answer to the client, not an unexpected failure of the request.
      expect(logged).toEqual([])
    }),
  )
})

describe('ledger MCP server over a refused worker request', () => {
  it.effect('reads LedgerUnavailable inside a worker request failure, for tools and resources', () =>
    Effect.gen(function* () {
      const refused = () =>
        Promise.reject(DbWorkerRequestError.fromCause('overview:query', LedgerUnavailable.of('damaged')))
      const queries: LedgerMcpQueries = {
        scope: refused,
        overview: refused,
        sessions: refused,
        models: refused,
        skills: refused,
        calls: refused,
      }
      const server = createLedgerMcpServer(queries)
      const client = new Client({ name: 'ledger-mcp-unavailable-test', version: '1.0.0' }, { capabilities: {} })
      const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair()
      yield* Effect.acquireRelease(
        Effect.promise(async () => {
          await server.connect(serverTransport)
          await client.connect(clientTransport)
        }),
        () => Effect.promise(() => client.close().then(() => server.close())),
      )
      const expected = `${LEDGER_DAMAGED_MESSAGE} Open Watchtower to rebuild it.`

      const result = yield* Effect.promise(() =>
        client.callTool({ name: 'ledger_sessions', arguments: {} }, CallToolResultSchema),
      )
      expect(result.isError).toBe(true)
      expect(result.content).toEqual([{ type: 'text', text: expected }])

      const resource = yield* Effect.flip(Effect.tryPromise(() => client.readResource({ uri: 'ledger://overview' })))
      expect(String(resource.cause)).toContain(expected)
    }),
  )
})
