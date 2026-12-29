import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import { LedgerIngest } from '@watchtower/core/ports/repository'
import { HttpFetch } from '@watchtower/infrastructure/ingestion/fetch-utils'
import { type EngineRuntime, openEngineRuntime } from '@watchtower/infrastructure/runtime/engine-runtime'
import {
  buildFixtureCachedCall,
  buildFixtureCachedFile,
  buildFixtureCachedTurn,
  FIXTURE_SOURCE_PATH,
} from '@watchtower/infrastructure/testing/fixtures/cached-file'
import * as Deferred from 'effect/Deferred'
import * as Effect from 'effect/Effect'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import { DbWorkerClient, type DbWorkerPort } from '../src/workers/client.js'
import { DbWorkerContext } from '../src/workers/context.js'
import type { DbWorkerEvent } from '../src/workers/protocol.js'
import type { DbWorkerCall } from '../src/workers/rpc-operations.js'

const PRICING = { 'demo-model': { input_cost_per_token: 0.000123, output_cost_per_token: 0.000456 } }
const scope = { period: 'lifetime' } as const

const idlePort = (): DbWorkerPort => ({ postMessage: () => {}, on: () => undefined, terminate: async () => 0 })

/** The real client over the real worker context, able to hold a computed read before it is delivered. */
class HeldReadWorker {
  readonly events: DbWorkerEvent[] = []
  readonly client: DbWorkerClient
  /** The write commits, but its caller sees a failure. */
  loseAcknowledgementOf: DbWorkerCall['tag'] | null = null
  private readonly context: DbWorkerContext
  private deliver: (event: DbWorkerEvent) => void = () => {}
  private held: { tag: string; computed: () => void; release: Deferred.Deferred<undefined> } | null = null

  constructor(
    directory: string,
    private readonly runtime: EngineRuntime,
  ) {
    const init = { dbPath: join(directory, 'ledger.db'), dataDir: directory, cacheDir: join(directory, 'cache') }
    this.context = new DbWorkerContext(
      init,
      event => {
        this.events.push(event)
        this.deliver(event)
      },
      { runtime },
    )
    this.client = new DbWorkerClient(init, 'unused', idlePort, (_worker, callbacks) => {
      this.deliver = callbacks.onEvent
      return Effect.succeed({ request: call => this.respond(call) })
    })
  }

  private respond(call: DbWorkerCall): Effect.Effect<unknown, unknown> {
    return Effect.tap(this.context.dispatchEffect(call), () => {
      if (call.tag === this.loseAcknowledgementOf) return Effect.fail(new Error('acknowledgement lost'))
      const held = this.held
      if (held?.tag !== call.tag) return Effect.void
      this.held = null
      held.computed()
      return Deferred.await(held.release)
    })
  }

  /** Resolves once the read has its value; `release` then lets the client receive it. */
  async hold(read: DbWorkerCall): Promise<{ response: Promise<unknown>; release: () => void }> {
    const release = Deferred.makeUnsafe<undefined>()
    let response: Promise<unknown> = Promise.resolve()
    await new Promise<void>((computed, reject) => {
      this.held = { tag: read.tag, computed, release }
      response = this.client.call(read)
      response.catch(reject)
    })
    return { response, release: () => Deferred.doneUnsafe(release, Effect.succeed(undefined)) }
  }

  async close(): Promise<void> {
    await this.client.shutdown()
    await this.context.close()
    await this.runtime.dispose()
  }
}

describe('a read in flight while a setting changes', () => {
  let directory = ''
  let worker: HeldReadWorker
  let respond: () => Promise<Response>

  beforeEach(() => {
    directory = mkdtempSync(join(tmpdir(), 'watchtower-stale-reads-'))
    vi.stubEnv('WATCHTOWER_CACHE_DIR', join(directory, 'pricing'))
    respond = async () => Response.json(PRICING)
    const runtime = openEngineRuntime(
      join(directory, 'ledger.db'),
      undefined,
      HttpFetch.layerWithFetch(() => respond()),
    )
    runtime.runSync(
      Effect.flatMap(LedgerIngest, ingest =>
        ingest.portIn({
          provider: 'opencode',
          envFingerprint: 'stale-reads',
          filePath: FIXTURE_SOURCE_PATH,
          verdict: 'new',
          cachedFile: buildFixtureCachedFile({
            turns: [
              buildFixtureCachedTurn(0, 'Use the skill', {
                calls: [{ ...buildFixtureCachedCall(0), skills: ['demo-skill'] }],
              }),
            ],
          }),
        }),
      ),
    )
    worker = new HeldReadWorker(directory, runtime)
  })

  afterEach(async () => {
    await worker.close()
    vi.unstubAllEnvs()
    rmSync(directory, { recursive: true, force: true })
  })

  const races: ReadonlyArray<{ read: DbWorkerCall; write: DbWorkerCall }> = [
    { read: { tag: 'currency:get', payload: undefined }, write: { tag: 'currency:set', payload: { code: 'EUR' } } },
    { read: { tag: 'cadence:get', payload: undefined }, write: { tag: 'cadence:set', payload: { value: 'manual' } } },
    {
      read: { tag: 'ledger-mcp:startup:get', payload: undefined },
      write: { tag: 'ledger-mcp:startup:set', payload: { mode: 'at-launch' } },
    },
    {
      read: { tag: 'skills:view', payload: { scope, thresholds: { frequency: 0, spread: 0 } } },
      write: { tag: 'skills:dismiss', payload: { source: 'skill', name: 'demo-skill', reason: 'routine' } },
    },
    { read: { tag: 'models:view', payload: { scope } }, write: { tag: 'pricing:refresh', payload: undefined } },
  ]

  it.each(races)('$read.tag resolves with the value after $write.tag', async ({ read, write }) => {
    // The exchange rate never arrives, so `currency:changed` cannot invalidate the read.
    if (write.tag === 'currency:set') respond = () => new Promise(() => {})
    const before = await worker.client.call(read)
    const { response, release } = await worker.hold(read)
    await worker.client.call(write)
    release()
    const received = await response

    const after = await worker.client.call(read)
    expect(after).not.toEqual(before)
    expect(received).toEqual(after)
  })

  it('cadence:get resolves with the committed value when the write reports a failure', async () => {
    const { response, release } = await worker.hold({ tag: 'cadence:get', payload: undefined })
    worker.loseAcknowledgementOf = 'cadence:set'
    const write = worker.client.call({ tag: 'cadence:set', payload: { value: 'manual' } })
    await expect(write).rejects.toThrow('acknowledgement lost')
    release()
    await expect(response).resolves.toBe('manual')
  })

  it.each(races)('$write.tag makes every window refetch only when prices changed', async ({ write }) => {
    if (write.tag === 'currency:set') respond = () => new Promise(() => {})
    await worker.client.call(write)
    const broadcasts = worker.events.filter(event => event.event === 'config:changed')
    expect(broadcasts).toHaveLength(write.tag === 'pricing:refresh' ? 1 : 0)
  })

  it('currency:get resolves with the rate a background refresh stored', async () => {
    let deliverRate = (_: Response): void => {}
    respond = () => new Promise(resolve => (deliverRate = resolve))
    await worker.client.call({ tag: 'currency:set', payload: { code: 'EUR' } })
    const { response, release } = await worker.hold({ tag: 'currency:get', payload: undefined })
    const changed = new Promise<void>(resolve => {
      worker.client.onEvent(event => {
        if (event.event === 'currency:changed') resolve()
      })
    })
    deliverRate(Response.json({ rates: { EUR: 0.9 } }))
    await changed
    release()
    await expect(response).resolves.toMatchObject({ code: 'EUR', rate: 0.9 })
  })

  it('a failed pricing refresh announces no change', async () => {
    respond = () => Promise.reject(new Error('offline'))
    await expect(worker.client.call({ tag: 'pricing:refresh', payload: undefined })).resolves.toMatchObject({
      ok: false,
    })
    expect(worker.events.filter(event => event.event === 'config:changed')).toEqual([])
  })
})
