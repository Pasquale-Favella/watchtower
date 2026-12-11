import { createServer, type Server } from 'node:http'

import * as Cause from 'effect/Cause'
import * as Effect from 'effect/Effect'
import * as Exit from 'effect/Exit'
import * as Fiber from 'effect/Fiber'
import * as Layer from 'effect/Layer'
import * as ManagedRuntime from 'effect/ManagedRuntime'
import * as Stream from 'effect/Stream'
import { afterEach, describe, expect, it } from 'vitest'

import type { DateRange } from '../src/core/domain/observations/types.js'
import { GatewayReports } from '../src/core/ports/gateway-reports.js'
import { Env } from '../src/infrastructure/config/environment.js'
import { HttpFetch } from '../src/infrastructure/ingestion/fetch-utils.js'
import { takeQueuedLogRecords } from '../src/infrastructure/ingestion/file-errors.js'
import { vercelGateway } from '../src/infrastructure/provider-adapters/vercel-gateway.js'
import { GatewayReportsLive } from '../src/infrastructure/services/gateway-reports-live.js'
import { deferred } from './helpers/deferred.js'

const RANGE: DateRange = {
  start: new Date('2026-01-01T00:00:00.000Z'),
  end: new Date('2026-01-31T00:00:00.000Z'),
}

afterEach(() => {
  takeQueuedLogRecords()
})

async function listen(server: Server): Promise<string> {
  await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve))
  const address = server.address()
  if (address === null || typeof address === 'string') throw new Error('Expected a TCP listener address')
  return `http://127.0.0.1:${address.port}`
}

async function closeServer(server: Server): Promise<void> {
  await new Promise<void>(resolve => server.close(() => resolve()))
}

function localFetch(serverUrl: string) {
  let calls = 0
  let requestSettled = false
  let bodySettled = false
  const bodyStarted = deferred<undefined>()
  const requestFinished = deferred<undefined>()
  const fetchImpl = (async (_input: string | URL | Request, init?: RequestInit) => {
    calls += 1
    try {
      const response = await globalThis.fetch(serverUrl, init)
      if (!response.body) return response
      const reader = response.body.getReader()
      const body = new ReadableStream<Uint8Array>({
        async pull(controller) {
          bodyStarted.resolve(undefined)
          try {
            const item = await reader.read()
            if (item.done) {
              bodySettled = true
              controller.close()
            } else {
              controller.enqueue(item.value)
            }
          } catch (error) {
            bodySettled = true
            controller.error(error)
          }
        },
        async cancel(reason) {
          try {
            await reader.cancel(reason)
          } finally {
            bodySettled = true
          }
        },
      })
      return new Response(body, { status: response.status, headers: response.headers })
    } finally {
      requestSettled = true
      requestFinished.resolve(undefined)
    }
  }) as typeof fetch
  return {
    fetch: fetchImpl,
    calls: () => calls,
    requestSettled: () => requestSettled,
    bodySettled: () => bodySettled,
    bodyStarted: bodyStarted.promise,
    requestFinished: requestFinished.promise,
  }
}

function gatewayRuntime(fetchImpl: typeof fetch): ManagedRuntime.ManagedRuntime<GatewayReports, never> {
  const dependencies = Layer.mergeAll(HttpFetch.layerWithFetch(fetchImpl), Env.layerWithGatewayKey('test-key'))
  return ManagedRuntime.make(GatewayReportsLive.pipe(Layer.provideMerge(dependencies)))
}

function expectInterrupted(exit: Exit.Exit<unknown, unknown>): void {
  expect(Exit.isFailure(exit) && Cause.hasInterruptsOnly(exit.cause)).toBe(true)
}

/** Forks the Gateway parser on the runtime; interrupting the returned fiber stops the scan. */
function forkParser(
  runtime: ManagedRuntime.ManagedRuntime<GatewayReports, never>,
  seenKeys: Set<string>,
): { fiber: Fiber.Fiber<unknown, unknown>; exit: Promise<Exit.Exit<unknown, unknown>> } {
  const fiber = runtime.runFork(
    Effect.gen(function* () {
      const reports = yield* GatewayReports
      const parser = vercelGateway.createSessionParser(
        { path: 'vercel-ai-gateway:report', project: 'Vercel AI Gateway', provider: 'vercel-gateway' },
        seenKeys,
        RANGE,
        { gatewayEnabled: true, fetchGatewayReport: range => reports.getReport(range) },
      )
      if (!parser.parseStream) throw new Error('Expected the native Gateway parser stream')
      return yield* Stream.runCollect(parser.parseStream())
    }),
  )
  return { fiber, exit: new Promise(resolve => fiber.addObserver(resolve)) }
}

describe('Vercel Gateway stop ownership', () => {
  it('cancels the native request on interruption and closes the remote connection', async () => {
    const requestStarted = deferred<undefined>()
    const socketFinished = deferred<undefined>()
    let socketClosed = false
    const server = createServer((_request, response) => {
      requestStarted.resolve(undefined)
      response.once('close', () => {
        socketClosed = true
        socketFinished.resolve(undefined)
      })
    })
    const serverUrl = await listen(server)

    const fetcher = localFetch(serverUrl)
    const runtime = gatewayRuntime(fetcher.fetch)
    const seenKeys = new Set<string>()
    const { fiber, exit } = forkParser(runtime, seenKeys)
    try {
      await requestStarted.promise
      fiber.interruptUnsafe()
      expectInterrupted(await exit)
      // Interruption aborts the HttpClient request; the native fetch settles with that abort.
      await fetcher.requestFinished
      expect(fetcher.requestSettled()).toBe(true)
      await socketFinished.promise
      expect(socketClosed).toBe(true)
      expect(fetcher.calls()).toBe(1)
      expect(seenKeys.size).toBe(0)
      expect(takeQueuedLogRecords()).toEqual([])
    } finally {
      fiber.interruptUnsafe()
      await runtime.dispose()
      await closeServer(server)
    }
  })

  it('cancels and drains a streaming JSON body on interruption without yielding or deduplicating a partial report', async () => {
    const headersSent = deferred<undefined>()
    const responseEnded = deferred<undefined>()
    let writesAfterClose = 0
    let socketClosed = false
    const server = createServer((_request, response) => {
      response.writeHead(200, { 'content-type': 'application/json' })
      response.write('{"results":[{"day":"2026-01-05","model":"openai/gpt-4o",')
      headersSent.resolve(undefined)
      const interval = setInterval(() => {
        if (response.destroyed) {
          writesAfterClose += 1
          return
        }
        response.write(' ')
      }, 10)
      response.once('close', () => {
        socketClosed = true
        clearInterval(interval)
        responseEnded.resolve(undefined)
      })
    })
    const serverUrl = await listen(server)
    const fetcher = localFetch(serverUrl)
    const runtime = gatewayRuntime(fetcher.fetch)
    const seenKeys = new Set<string>()
    const { fiber, exit } = forkParser(runtime, seenKeys)
    try {
      await headersSent.promise
      await fetcher.bodyStarted
      fiber.interruptUnsafe()
      expectInterrupted(await exit)
      expect(fetcher.bodySettled()).toBe(true)
      await responseEnded.promise
      expect(socketClosed).toBe(true)
      expect(fetcher.calls()).toBe(1)
      expect(writesAfterClose).toBe(0)
      expect(seenKeys.size).toBe(0)
      expect(takeQueuedLogRecords()).toEqual([])
    } finally {
      fiber.interruptUnsafe()
      await runtime.dispose()
      await closeServer(server)
    }
  })

  it('uses the composed GatewayReports capability after startup without reading global fetch or env', async () => {
    const originalFetch = globalThis.fetch
    const envBefore = { ...process.env }
    const results = [
      { day: '2026-01-05', model: 'openai/gpt-4o', total_cost: 1.5, input_tokens: 10, output_tokens: 20 },
    ]
    let injectedCalls = 0
    const injectedFetch = (async () => {
      injectedCalls += 1
      return new Response(JSON.stringify({ results }), { status: 200 })
    }) as typeof fetch
    const runtime = gatewayRuntime(injectedFetch)
    const reports = await runtime.runPromise(GatewayReports)
    const seenKeys = new Set<string>()

    try {
      ;(globalThis as { fetch: typeof fetch }).fetch = (() => {
        throw new Error('parser must not read global fetch')
      }) as typeof fetch
      process.env['AI_GATEWAY_API_KEY'] = 'changed-after-runtime-start'
      process.env['VERCEL_OIDC_TOKEN'] = 'changed-after-runtime-start'

      const parser = vercelGateway.createSessionParser(
        { path: 'vercel-ai-gateway:report', project: 'Vercel AI Gateway', provider: 'vercel-gateway' },
        seenKeys,
        RANGE,
        {
          gatewayEnabled: true,
          fetchGatewayReport: range => reports.getReport(range),
        },
      )
      if (!parser.parseStream) throw new Error('Expected the native Gateway parser stream')
      const rows = await runtime.runPromise(Stream.runCollect(parser.parseStream()))

      expect(injectedCalls).toBe(1)
      expect(Array.from(rows)).toHaveLength(1)
      expect(seenKeys.has('vercel-gateway:2026-01-05:openai/gpt-4o')).toBe(true)
      expect(process.env).not.toEqual(envBefore)
      expect(takeQueuedLogRecords()).toEqual([])
    } finally {
      ;(globalThis as { fetch: typeof fetch }).fetch = originalFetch
      for (const key of ['AI_GATEWAY_API_KEY', 'VERCEL_OIDC_TOKEN']) {
        const value = envBefore[key]
        if (value === undefined) Reflect.deleteProperty(process.env, key)
        else process.env[key] = value
      }
      await runtime.dispose()
    }
  })

  it('finishes interruption without waiting for a fetch that ignores its abort signal', async () => {
    const started = deferred<undefined>()
    const drained = deferred<Response>()
    const runtime = gatewayRuntime((async () => {
      started.resolve(undefined)
      return drained.promise
    }) as typeof fetch)
    const seenKeys = new Set<string>()
    const { fiber, exit } = forkParser(runtime, seenKeys)
    try {
      await started.promise
      fiber.interruptUnsafe()
      expectInterrupted(await exit)
      expect(seenKeys.size).toBe(0)
    } finally {
      drained.reject(new Error('test cleanup'))
      await runtime.dispose()
    }
  })
})
