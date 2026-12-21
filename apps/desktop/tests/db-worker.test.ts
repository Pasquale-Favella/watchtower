import { strict as assert } from 'node:assert'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { createServer } from 'node:http'
import { tmpdir } from 'node:os'
import { basename, dirname, join, resolve } from 'node:path'

import * as NodeFileSystem from '@effect/platform-node/NodeFileSystem'
import type { AppConfig } from '@watchtower/infrastructure/config/app-config'
import { HttpFetch } from '@watchtower/infrastructure/ingestion/fetch-utils'
import { runScan, ScanAbortedError, type ScanMetadata } from '@watchtower/infrastructure/ingestion/scan'
import {
  OperationalLog,
  type OperationalLogSink,
  SCAN_DURATION_COUNTER,
} from '@watchtower/infrastructure/logging/operational-log'
import {
  type EngineOverrides,
  type EngineRuntime,
  openEngineRuntime,
} from '@watchtower/infrastructure/runtime/engine-runtime'
import { appConfigWithValues } from '@watchtower/infrastructure/testing/support/app-config'
import type { OverviewScope } from '@watchtower/shared/schemas/overview'
import { it as effectIt, observeSleeps, type SleepObserver } from '@watchtower/test-support/effect'
import * as Cause from 'effect/Cause'
import * as Duration from 'effect/Duration'
import * as Effect from 'effect/Effect'
import * as Exit from 'effect/Exit'
import * as Fiber from 'effect/Fiber'
import type * as FileSystem from 'effect/FileSystem'
import * as Layer from 'effect/Layer'
import * as Queue from 'effect/Queue'
import * as Schedule from 'effect/Schedule'
import * as TestClock from 'effect/testing/TestClock'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import {
  DB_WORKER_REQUEST_CAPACITY,
  DbWorkerClient,
  nextRespawnAttempt,
  RESPAWN_BACKOFF_BASE_MS,
  RESPAWN_BACKOFF_CAP_MS,
  RESPAWN_BACKOFF_RESET_AFTER_MS,
  respawnBackoffDelayForAttempt,
} from '../src/platform/electron/workers/client.js'
import { DbWorkerContext } from '../src/platform/electron/workers/context.js'
import type { DbWorkerEvent } from '../src/platform/electron/workers/protocol.js'
import {
  addAliasCall,
  type ControlledCall,
  type ControlledDbWorker,
  type ControlledTransport,
  type ControlledWorker,
  currencyGetCall,
  makeControlledDbWorker,
  makeScopedControlledDbWorker,
  overviewCall,
  scanAbortCall,
  scanStartCall,
} from './db-worker-transport-helper.js'

function tempDataDir(): string {
  return mkdtempSync(join(tmpdir(), 'watchtower-dbworker-'))
}

function removeTempDir(directory: string, prefix: string): void {
  const target = resolve(directory)
  assert.equal(dirname(target), resolve(tmpdir()))
  assert.ok(basename(target).startsWith(prefix))
  rmSync(target, { recursive: true, force: true })
}

function okFetch(body: unknown): typeof fetch {
  return (async () =>
    new Response(JSON.stringify(body), {
      status: 200,
      headers: { 'content-type': 'application/json' },
    })) as typeof fetch
}

/** A non-2xx answer: never a transient fetch error, so pricing falls back to the snapshot without a retry. */
function statusFetch(status: number): typeof fetch {
  return (async () => new Response(null, { status })) as typeof fetch
}

function throwingFetch(message = 'offline'): typeof fetch {
  return (async () => {
    throw new Error(message)
  }) as unknown as typeof fetch
}

describe('DbWorkerContext ops (ADR 0023)', () => {
  let dir = ''
  let ctx: DbWorkerContext | null = null
  let runtime: EngineRuntime | null = null
  const events: DbWorkerEvent[] = []

  /** Uses the same runtime, client and migrations as worker boot. */
  function openWith<Overrides extends EngineOverrides = never>(runtimeLayer?: Layer.Layer<Overrides>): DbWorkerContext {
    dir = tempDataDir()
    const init = { dbPath: join(dir, 'ledger.db'), dataDir: dir, cacheDir: join(dir, 'cache') }
    runtime = openEngineRuntime(init.dbPath, undefined, runtimeLayer)
    ctx = new DbWorkerContext(init, event => events.push(event), { runtime })
    return ctx
  }

  function open(): DbWorkerContext {
    return openWith()
  }

  afterEach(async () => {
    events.length = 0
    try {
      await ctx?.close()
    } finally {
      try {
        await runtime?.dispose()
      } finally {
        ctx = null
        runtime = null
        if (dir) removeTempDir(dir, 'watchtower-dbworker-')
        dir = ''
      }
    }
  })

  it('traces each request in an rpc.worker server span filed at debug by the worker tracer', async () => {
    dir = tempDataDir()
    const init = { dbPath: join(dir, 'ledger.db'), dataDir: dir, cacheDir: join(dir, 'cache') }
    const spans: Array<Record<string, unknown>> = []
    const sink: OperationalLogSink = {
      emit: (level, event, fields) => {
        if (event === 'effect.span') spans.push({ level, ...fields })
      },
    }
    runtime = openEngineRuntime(init.dbPath, sink)
    ctx = new DbWorkerContext(init, event => events.push(event), { runtime })
    await ctx.dispatch('currency:list', [])
    expect(spans.filter(span => span['op'] === 'rpc.worker.currency:list')).toEqual([
      expect.objectContaining({ level: 'debug', kind: 'server' }),
    ])
  })

  it('reports an unscanned status on a fresh ledger', async () => {
    const status = (await open().dispatch('store:status', [])) as { scanned: boolean }
    expect(status.scanned).toBe(false)
  })

  it('answers scan:active from its own scan ownership (idle when nothing runs)', async () => {
    expect(await open().dispatch('scan:active', [])).toBe(false)
  })

  it('round-trips the refresh cadence and reschedules without throwing', async () => {
    const c = open()
    expect(await c.dispatch('cadence:get', [])).toBe('1m')
    expect(await c.dispatch('cadence:set', ['5m'])).toBe('5m')
    expect(await c.dispatch('cadence:get', [])).toBe('5m')
  })

  it('delays cadence ticks and cancels the prior schedule when reconfigured', async () => {
    vi.useFakeTimers()
    const c = open()
    const triggerScan = vi
      .spyOn(c as unknown as { triggerBackgroundScanEffect: () => Effect.Effect<void> }, 'triggerBackgroundScanEffect')
      .mockReturnValue(Effect.void)

    try {
      await c.dispatch('cadence:set', ['30s'])
      await vi.advanceTimersByTimeAsync(29_999)
      expect(triggerScan).not.toHaveBeenCalled()
      await vi.advanceTimersByTimeAsync(1)
      expect(triggerScan).toHaveBeenCalledTimes(1)

      await c.dispatch('cadence:set', ['1m'])
      await vi.advanceTimersByTimeAsync(30_000)
      expect(triggerScan).toHaveBeenCalledTimes(1)
      await vi.advanceTimersByTimeAsync(30_000)
      expect(triggerScan).toHaveBeenCalledTimes(2)

      await c.dispatch('cadence:set', ['manual'])
      await vi.advanceTimersByTimeAsync(60_000)
      expect(triggerScan).toHaveBeenCalledTimes(2)
    } finally {
      await c.close()
      vi.useRealTimers()
    }
  })

  it('writes model aliases with a config:changed event and validates input', async () => {
    const c = open()
    expect(await c.dispatch('models:addAlias', ['foo-model', 'gpt-4'])).toEqual({ ok: true })
    expect(events).toContainEqual({ event: 'config:changed' })
    expect(await c.dispatch('models:getAliases', [])).toEqual([{ model: 'foo-model', aliasOf: 'gpt-4' }])
    await expect(c.dispatch('models:addAlias', ['', 'gpt-4'])).rejects.toThrow(/non-empty/)
    expect(await c.dispatch('models:removeAlias', ['foo-model'])).toEqual({ ok: true })
    expect(await c.dispatch('models:getAliases', [])).toEqual([])
  })

  it('writes price overrides and validates input', async () => {
    const c = open()
    expect(await c.dispatch('models:setPrice', ['foo-model', 1, 2])).toEqual({ ok: true })
    expect(await c.dispatch('models:getPriceOverrides', [])).toEqual([
      { model: 'foo-model', inputPricePerMillion: 1, outputPricePerMillion: 2 },
    ])
    await expect(c.dispatch('models:setPrice', ['foo-model', -1, 2])).rejects.toThrow(/non-negative/)
    expect(await c.dispatch('models:removePriceOverride', ['foo-model'])).toEqual({ ok: true })
  })

  it('records skill dismissals', async () => {
    const c = open()
    expect(await c.dispatch('skills:dismiss', [{ source: 'bash', name: 'git commit', reason: 'one-off' }])).toEqual({
      ok: true,
    })
  })

  it('answers an empty overview with a null dataStart', async () => {
    const payload = (await open().dispatch('overview:query', [{ period: 'today' }])) as { dataStart: null }
    expect(payload.dataStart).toBeNull()
  })

  it('serves currency reads locally and rejects bogus codes', async () => {
    const c = open()
    expect(await c.dispatch('currency:get', [])).toMatchObject({ code: 'USD', rate: 1 })
    expect(Array.isArray(await c.dispatch('currency:list', []))).toBe(true)
    await expect(c.dispatch('currency:set', ['ZZZ'])).rejects.toThrow(/ISO 4217/)
  })

  it('persists the local ledger MCP startup mode and defaults to on-demand', async () => {
    const c = open()
    expect(await c.dispatch('ledger-mcp:startup:get', [])).toBe('on-demand')
    expect(await c.dispatch('ledger-mcp:startup:set', ['at-launch'])).toBe('at-launch')
    expect(await c.dispatch('ledger-mcp:startup:get', [])).toBe('at-launch')
    expect(await c.dispatch('ledger-mcp:startup:set', ['invalid'])).toBe('on-demand')
  })

  it('reports settings sizes for the temp data dir', async () => {
    const info = (await open().dispatch('settings:info', [])) as { dataDir: string; dbSize: number }
    expect(info.dataDir).toBe(dir)
    expect(info.dbSize).toBeGreaterThan(0)
  })

  it('emits ledger reset after the clear commits even when post-clear settings info fails', async () => {
    dir = tempDataDir()
    const init = { dbPath: join(dir, 'ledger.db'), dataDir: dir, cacheDir: join(dir, 'cache') }
    runtime = openEngineRuntime(init.dbPath)
    ctx = new DbWorkerContext(init, event => events.push(event), {
      runtime,
      readSettingsInfo: () => Effect.fail(new Error('post-clear settings info failed')),
    })

    await expect(ctx.dispatch('settings:clear', [])).rejects.toThrow('post-clear settings info failed')
    expect(events).toContainEqual({ event: 'ledger:reset' })
    expect(await ctx.dispatch('store:status', [])).toEqual({ scanned: false })
  })

  it('scan:abort is a no-op without a running scan and unknown ops throw', async () => {
    const c = open()
    await expect(c.dispatch('scan:abort', [])).resolves.toBeNull()
    await expect(c.dispatch('unknown:op', [])).rejects.toThrow(/unknown db-worker op/)
  })

  it('emits oplog scan lifecycle records over the host channel (#128)', async () => {
    // The scan refreshes pricing over HTTP; this test asserts the record shape, not pricing, so the fetch fails fast
    // instead of reaching the network.
    const c = openWith(HttpFetch.layerWithFetch(throwingFetch()))
    // Scoped to a provider that matches nothing, the same idiom
    // `lifetimeOptions()` already uses below. This test asserts the SHAPE of the
    // lifecycle records over the host channel, not any count, so real provider
    // discovery bought it nothing — while making it the slowest test in the
    // suite: an unscoped scan walks every real provider dir on the host, which
    // measured 116.6s here against the 120s `testTimeout`. That is 2.8% of
    // headroom on an idle machine, so it tipped over under the full suite's
    // parallel load and failed on machines that had nothing wrong with them. The
    // cost also grew with however many sessions the host had accumulated, which
    // is exactly the direction this test should not move in. A bounded scan
    // still emits `scan.start` -> progress -> `scan.finish` and still exercises
    // the host-channel relay; the per-provider counters are 0, and the shape
    // assertions below hold unchanged.
    await expect(c.dispatch('scan:start', [{ provider: '__oplog-lifecycle-no-such-provider__' }])).resolves.toEqual({
      ok: true,
    })
    const oplogs = events.filter(event => event.event === 'oplog')
    expect(oplogs[0]).toMatchObject({ level: 'info', logEvent: 'scan.start', fields: { op: 'scan' } })
    // Discovery reads the real provider dirs, so counts vary per machine —
    // assert the shape (allowlisted totals), not the values.
    const finish = oplogs.find(
      event => event.event === 'oplog' && (event as { logEvent: string }).logEvent === 'scan.finish',
    )
    expect(finish).toMatchObject({ level: 'info' })
    const fields = (finish as { fields: Record<string, unknown> }).fields
    expect(fields['op']).toBe('scan')
    for (const key of ['ported', 'unparsed', 'failed']) {
      expect(typeof fields[key]).toBe('number')
    }
  })

  it('shuts down idempotently for the quit path', async () => {
    const c = open()
    await expect(c.dispatch('shutdown', [])).resolves.toBeNull()
    await expect(c.dispatch('shutdown', [])).resolves.toBeNull()
  })

  it('interrupts a manual scan and waits for parser drainage before closing the ledger', async () => {
    const c = open()
    let resolveScan!: (metadata: ScanMetadata) => void
    const scanResult = new Promise<ScanMetadata>(resolve => {
      resolveScan = resolve
    })
    const scanEffect = Effect.uninterruptible(Effect.tryPromise({ try: () => scanResult, catch: cause => cause }))
    const performScan = vi
      .spyOn(c as unknown as { performScan: (...args: never[]) => Effect.Effect<ScanMetadata, unknown> }, 'performScan')
      .mockReturnValue(scanEffect)
    const request = c.dispatch('scan:start', [])
    await vi.waitFor(() => expect(performScan).toHaveBeenCalledOnce())

    let scanSettled = false
    void request.then(
      () => {
        scanSettled = true
      },
      () => {
        scanSettled = true
      },
    )
    let closed = false
    const closing = c.close().then(() => {
      closed = true
    })
    await Promise.resolve()
    expect(scanSettled).toBe(false)
    expect(closed).toBe(false)

    resolveScan({
      scanId: 'test',
      startedAt: new Date().toISOString(),
      completedAt: new Date().toISOString(),
      portedFiles: 0,
      unchangedFiles: 0,
      failedFiles: 0,
      perProvider: [],
      aborted: false,
    })
    await expect(request).resolves.toMatchObject({ ok: false, aborted: true, error: 'scan aborted' })
    await closing
    expect(closed).toBe(true)
  })

  it('interrupts a background scan and waits for parser drainage before closing the scan scope', async () => {
    const c = open()
    let resolveScan!: (metadata: ScanMetadata) => void
    const scanResult = new Promise<ScanMetadata>(resolve => {
      resolveScan = resolve
    })
    vi.spyOn(
      c as unknown as { performScan: (...args: never[]) => Effect.Effect<ScanMetadata, unknown> },
      'performScan',
    ).mockReturnValue(Effect.uninterruptible(Effect.tryPromise({ try: () => scanResult, catch: cause => cause })))

    const worker = c as unknown as { triggerBackgroundScanEffect(): Effect.Effect<void> }
    const activeRuntime = runtime
    if (!activeRuntime) throw new Error('DbWorker runtime was not initialized')
    await activeRuntime.runPromise(worker.triggerBackgroundScanEffect())
    await vi.waitFor(() => expect((c as unknown as { activeScan: unknown }).activeScan).not.toBeNull())

    let eventsAtClose: DbWorkerEvent[] | undefined
    const closing = c.close().then(() => {
      eventsAtClose = [...events]
    })
    await Promise.resolve()
    expect(eventsAtClose).toBeUndefined()

    resolveScan({
      scanId: 'background-test',
      startedAt: new Date().toISOString(),
      completedAt: new Date().toISOString(),
      portedFiles: 1,
      unchangedFiles: 0,
      failedFiles: 0,
      perProvider: [],
      aborted: false,
    })
    await closing

    expect(eventsAtClose).not.toContainEqual(expect.objectContaining({ event: 'store:changed' }))
    expect(eventsAtClose).not.toContainEqual(expect.objectContaining({ event: 'oplog', logEvent: 'scan.finish' }))
    expect((c as unknown as { activeScan: unknown }).activeScan).toBeNull()
  })

  it('clears a background scan owner when startup event emission defects', async () => {
    const c = open()
    const worker = c as unknown as { triggerBackgroundScanEffect(): Effect.Effect<void> }
    const startFailure = new Error('scan start event failed')
    vi.spyOn(c as unknown as { emitScanStart: () => void }, 'emitScanStart').mockImplementation(() => {
      throw startFailure
    })
    const performScan = vi.spyOn(
      c as unknown as { performScan: (...args: never[]) => Effect.Effect<ScanMetadata, unknown> },
      'performScan',
    )
    const activeRuntime = runtime
    if (!activeRuntime) throw new Error('DbWorker runtime was not initialized')

    await expect(activeRuntime.runPromise(worker.triggerBackgroundScanEffect())).rejects.toThrow(startFailure)
    expect(performScan).not.toHaveBeenCalled()
    expect((c as unknown as { activeScan: unknown }).activeScan).toBeNull()
  })

  it('rolls back manual scan admission when the start event defects', async () => {
    const c = open()
    const startFailure = new Error('manual scan start event failed')
    let closing: Promise<void> | undefined
    vi.spyOn(c as unknown as { emitScanStart: (provider?: string) => void }, 'emitScanStart').mockImplementation(() => {
      closing = c.close()
      throw startFailure
    })
    const performScan = vi.spyOn(
      c as unknown as { performScan: (...args: never[]) => Effect.Effect<ScanMetadata, unknown> },
      'performScan',
    )

    await expect(c.dispatch('scan:start', [])).rejects.toBe(startFailure)
    await closing
    expect(performScan).not.toHaveBeenCalled()
    expect((c as unknown as { activeScan: unknown }).activeScan).toBeNull()
  })

  it('owns manual finish failures and blocks replacement until failure events finish', async () => {
    const c = open()
    const finishFailure = new Error('SQLITE_CORRUPT at C:\\Users\\alice\\ledger.db: secret-row-value')
    const metadata: ScanMetadata = {
      scanId: 'manual-finish-failure',
      startedAt: new Date().toISOString(),
      completedAt: new Date().toISOString(),
      portedFiles: 0,
      unchangedFiles: 0,
      failedFiles: 0,
      perProvider: [],
      aborted: false,
    }
    vi.spyOn(
      c as unknown as { performScan: (...args: never[]) => Effect.Effect<ScanMetadata, unknown> },
      'performScan',
    ).mockReturnValue(Effect.succeed(metadata))
    let replacement: Promise<unknown> | undefined
    vi.spyOn(c as unknown as { emitScanFinish: (result: ScanMetadata) => void }, 'emitScanFinish').mockImplementation(
      () => {
        replacement = c.dispatch('scan:start', [])
        throw finishFailure
      },
    )

    await expect(c.dispatch('scan:start', [])).resolves.toEqual({
      ok: false,
      aborted: false,
      error: 'The scan failed.',
    })
    await expect(replacement).resolves.toEqual({ ok: false, alreadyRunning: true })
    expect((c as unknown as { activeScan: unknown }).activeScan).toBeNull()
    expect(events).toContainEqual({ event: 'scan:error', manual: true, message: 'The scan failed.' })
    expect(events).toContainEqual(expect.objectContaining({ event: 'oplog', logEvent: 'scan.error', level: 'error' }))
    expect(JSON.stringify(events)).not.toContain('secret-row-value')
  })

  it('keeps private scan failures out of result envelopes and events', async () => {
    const c = open()
    const failure = new Error('SQLITE_ERROR in C:\\Users\\alice\\ledger.db: private-column=value')
    vi.spyOn(
      c as unknown as { performScan: (...args: never[]) => Effect.Effect<ScanMetadata, unknown> },
      'performScan',
    ).mockReturnValue(Effect.fail(failure))

    const result = await c.dispatch('scan:start', [])
    expect(result).toEqual({ ok: false, aborted: false, error: 'The scan failed.' })
    expect(events).toContainEqual({ event: 'scan:error', manual: true, message: 'The scan failed.' })
    expect(JSON.stringify({ result, events })).not.toMatch(/private-column|ledger\.db|alice/)
  })

  it('scan:abort interrupts the running scan fiber and maps to {ok:false, aborted:true}', async () => {
    const c = open()
    const scanResult = new Promise<ScanMetadata>(() => {})
    const scanEffect = Effect.tryPromise({ try: () => scanResult, catch: cause => cause })
    vi.spyOn(
      c as unknown as { performScan: (...args: never[]) => Effect.Effect<ScanMetadata, unknown> },
      'performScan',
    ).mockReturnValue(scanEffect)
    const request = c.dispatch('scan:start', [])
    await vi.waitFor(() => expect((c as unknown as { activeScan: unknown }).activeScan).not.toBeNull())
    await expect(c.dispatch('scan:start', [])).resolves.toEqual({ ok: false, alreadyRunning: true })
    await expect(c.dispatch('scan:active', [])).resolves.toBe(true)
    await expect(c.dispatch('scan:abort', [])).resolves.toBeNull()
    await expect(request).resolves.toMatchObject({ ok: false, aborted: true })
    await expect(c.dispatch('scan:active', [])).resolves.toBe(false)
    expect(events).toContainEqual({ event: 'scan:error', manual: true, message: 'scan aborted' })
  })

  it('close interrupts admitted scan work before closing the SQL runtime', async () => {
    const c = open()
    let requestSignal: AbortSignal | undefined
    let scanSignalListener: ((signal: AbortSignal) => void) | undefined
    const scanResult = new Promise<ScanMetadata>((_resolve, reject) => {
      // Model parser I/O that only returns when its Effect interruption reaches
      // the Promise boundary.
      const listen = (signal: AbortSignal): void => {
        requestSignal = signal
        signal.addEventListener('abort', () => reject(new ScanAbortedError({ message: 'scan aborted' })), {
          once: true,
        })
      }
      scanSignalListener = listen
    })
    vi.spyOn(
      c as unknown as { performScan: (...args: never[]) => Effect.Effect<ScanMetadata, unknown> },
      'performScan',
    ).mockReturnValue(
      Effect.tryPromise({
        try: signal => {
          scanSignalListener?.(signal)
          return scanResult
        },
        catch: cause => cause,
      }),
    )

    const request = c.dispatch('scan:start', [])
    await vi.waitFor(() => expect(requestSignal).toBeDefined())
    await c.close()

    expect(requestSignal?.aborted).toBe(true)
    await expect(request).resolves.toMatchObject({ ok: false, aborted: true })
    expect(events).toContainEqual({ event: 'scan:error', manual: true, message: 'scan aborted' })
  })

  it('close waits for an uninterruptible parser Promise to drain before releasing SQL', async () => {
    const c = open()
    let finishScan!: (error: Error) => void
    let scanStarted = false
    const scanResult = new Promise<ScanMetadata>((_resolve, reject) => {
      finishScan = reject
    })
    vi.spyOn(
      c as unknown as { performScan: (...args: never[]) => Effect.Effect<ScanMetadata, unknown> },
      'performScan',
    ).mockReturnValue(
      Effect.uninterruptible(
        Effect.tryPromise({
          try: () => {
            scanStarted = true
            return scanResult
          },
          catch: cause => cause,
        }),
      ),
    )

    const request = c.dispatch('scan:start', [])
    await vi.waitFor(() => expect(scanStarted).toBe(true))
    let closeFinished = false
    const closing = c.close().then(() => {
      closeFinished = true
    })
    await vi.waitFor(() => expect((c as unknown as { closed: boolean }).closed).toBe(true))

    expect(closeFinished).toBe(false)
    finishScan(new ScanAbortedError({ message: 'scan aborted' }))
    await closing
    await expect(request).resolves.toMatchObject({ ok: false, aborted: true })
    expect(closeFinished).toBe(true)
  })

  it('close before manual work registration marks the owner aborted without starting work', async () => {
    const c = open()
    const performScan = vi.spyOn(
      c as unknown as { performScan: (...args: never[]) => Effect.Effect<ScanMetadata, unknown> },
      'performScan',
    )
    let closeRequest: Promise<void> | undefined
    // The event callback runs after owner admission and just before its fiber is registered.
    vi.spyOn(c as unknown as { emitScanStart: (provider?: string) => void }, 'emitScanStart').mockImplementation(() => {
      closeRequest = c.close()
    })

    await expect(c.dispatch('scan:start', [])).resolves.toMatchObject({ ok: false, aborted: true })
    await closeRequest

    expect(performScan).not.toHaveBeenCalled()
    expect((c as unknown as { activeScan: unknown }).activeScan).toBeNull()
  })

  it('reports an abort before manual work registration without starting the scan', async () => {
    const c = open()
    const performScan = vi.spyOn(
      c as unknown as { performScan: (...args: never[]) => Effect.Effect<ScanMetadata, unknown> },
      'performScan',
    )
    let abortRequest: Promise<unknown> | undefined
    // Abort at the same synchronous boundary exercised by production admission.
    vi.spyOn(c as unknown as { emitScanStart: (provider?: string) => void }, 'emitScanStart').mockImplementation(() => {
      abortRequest = c.dispatch('scan:abort', [])
    })

    await expect(c.dispatch('scan:start', [])).resolves.toEqual({ ok: false, aborted: true, error: 'scan aborted' })
    await expect(abortRequest).resolves.toBeNull()
    expect(performScan).not.toHaveBeenCalled()
    expect(events).toContainEqual({ event: 'scan:error', manual: true, message: 'scan aborted' })
    expect(events).toContainEqual(expect.objectContaining({ event: 'oplog', logEvent: 'scan.abort', level: 'warn' }))
    expect((c as unknown as { activeScan: unknown }).activeScan).toBeNull()
  })

  it('ScanAbortedError TaggedError preserves instanceof, name, message, _tag (parser name-check)', () => {
    const err = new ScanAbortedError({ message: 'scan aborted' })
    // instanceof (class NAME preserved) — Promise-boundary seams + context envelope
    expect(err).toBeInstanceOf(ScanAbortedError)
    expect(err).toBeInstanceOf(Error)
    // parser.ts safeEmitDelta re-throws BY NAME (~lines 68-74, forbidden, never edited)
    expect((err as Error).name).toBe('ScanAbortedError')
    expect((err as unknown as { _tag: string })._tag).toBe('ScanAbortedError')
    expect(err.message).toBe('scan aborted')
    // Simulated parser check (mirrors `err?.name === 'ScanAbortedError'`)
    const rethrowsByName = (e: unknown): boolean => (e as Error | undefined)?.name === 'ScanAbortedError'
    expect(rethrowsByName(err)).toBe(true)
    expect(rethrowsByName(new Error('boom'))).toBe(false)
  })

  it('typed ScanAbortedError maps to the unchanged envelope without aborting the owner', async () => {
    const c = open()
    // Fail with the TAGGED error directly — flag stays false, proving the typed
    // `_tag` path (Effect-native `catchTag` in `performScan`) maps without
    // setting the per-scan owner abort state. Envelopes stay byte-identical.
    vi.spyOn(
      c as unknown as { performScan: (...args: never[]) => Effect.Effect<ScanMetadata, unknown> },
      'performScan',
    ).mockReturnValue(Effect.fail(new ScanAbortedError({ message: 'scan aborted' })))
    const result = (await c.dispatch('scan:start', [])) as { ok: boolean; aborted: boolean; error: string }
    expect(result).toMatchObject({ ok: false, aborted: true })
    expect(result.error).toBe('scan aborted')
    expect((c as unknown as { activeScan: unknown }).activeScan).toBeNull()
    expect(events).toContainEqual({ event: 'scan:error', manual: true, message: 'scan aborted' })
    expect(events).toContainEqual(expect.objectContaining({ event: 'oplog', logEvent: 'scan.abort', level: 'warn' }))
    expect(events.filter(event => event.event === 'store:changed')).toHaveLength(0)
  })

  it('waits for a cancelled FX request before closing the ledger', async () => {
    let requestSignal: AbortSignal | undefined
    let markRequestStarted!: () => void
    let markResponseClosed!: () => void
    const requestStarted = new Promise<void>(resolve => (markRequestStarted = resolve))
    const responseClosed = new Promise<void>(resolve => (markResponseClosed = resolve))
    const server = createServer((_request, response) => {
      markRequestStarted()
      response.writeHead(200, { 'content-type': 'application/json' })
      response.write('{"rates":')
      response.once('close', markResponseClosed)
    })
    await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve))
    const address = server.address()
    if (!address || typeof address === 'string') throw new Error('Expected an HTTP listener address')
    const nativeFetch = globalThis.fetch
    const fetchImpl: typeof fetch = (_input, init) => {
      requestSignal = init?.signal ?? undefined
      return nativeFetch(`http://127.0.0.1:${address.port}/fx`, init)
    }
    const c = openWith(HttpFetch.layerWithFetch(fetchImpl))

    try {
      await c.dispatch('currency:set', ['EUR'])
      await requestStarted

      let closed = false
      const closing = c.close().then(() => {
        closed = true
      })
      await vi.waitFor(() => expect(requestSignal?.aborted).toBe(true))
      expect(closed).toBe(false)
      await responseClosed

      await closing
      expect(closed).toBe(true)
      await expect(c.dispatch('currency:get', [])).rejects.toThrow(/shutting down/)
    } finally {
      await c.close()
      server.closeAllConnections()
      await new Promise<void>(resolve => server.close(() => resolve()))
    }
  })

  it('pricing:refresh runs the Effect path and maps typed errors to {ok:false}', async () => {
    const pricingCacheDir = mkdtempSync(join(tmpdir(), 'watchtower-pricing-wiring-'))
    process.env['WATCHTOWER_CACHE_DIR'] = pricingCacheDir
    let delegate: typeof fetch = okFetch({
      'wiring-test-model': { input_cost_per_token: 0.000001, output_cost_per_token: 0.000002 },
    })
    const fetchImpl: typeof fetch = (input, init) => delegate(input, init)
    const c = openWith(HttpFetch.layerWithFetch(fetchImpl))
    try {
      await expect(c.dispatch('pricing:refresh', [])).resolves.toEqual({ ok: true })

      delegate = throwingFetch()
      const failed = (await c.dispatch('pricing:refresh', [])) as { ok: boolean; error?: string }
      expect(failed.ok).toBe(false)
      expect(failed.error).toBe('Pricing refresh failed.')
    } finally {
      try {
        await c.close()
        delete process.env['WATCHTOWER_CACHE_DIR']
      } finally {
        removeTempDir(pricingCacheDir, 'watchtower-pricing-wiring-')
      }
    }
  })

  it('currency:set refreshes via the Effect FX path and emits currency:changed', async () => {
    const seenUrls: string[] = []
    const fetchImpl: typeof fetch = async input => {
      seenUrls.push(String(input))
      return new Response(JSON.stringify({ rates: { EUR: 0.9 } }), {
        status: 200,
        headers: { 'content-type': 'application/json' },
      })
    }
    const c = openWith(HttpFetch.layerWithFetch(fetchImpl))
    try {
      const immediate = (await c.dispatch('currency:set', ['EUR'])) as { code: string }
      expect(immediate.code).toBe('EUR')
      await vi.waitFor(() => {
        expect(seenUrls.some(url => url.includes('frankfurter') && url.includes('EUR'))).toBe(true)
        expect(events.some(event => event.event === 'currency:changed')).toBe(true)
      })
      const changed = events.find(event => event.event === 'currency:changed') as {
        event: string
        currency: { rate: number }
      }
      expect(changed.currency.rate).toBe(0.9)
    } finally {
      await c.close()
    }
  })
})

describe('SCAN_DURATION_COUNTER wiring (Wave 5, fake/throwing sinks, TestClock)', () => {
  type SinkRecord = { level: string; event: string; fields: Record<string, unknown>; context: string }

  function makeFakeSink(): { sink: OperationalLogSink; records: SinkRecord[] } {
    const records: SinkRecord[] = []
    const sink: OperationalLogSink = {
      emit: (level, event, fields, context) => {
        records.push({ level, event, fields: { ...fields }, context })
      },
    }
    return { sink, records }
  }

  // Pin the pricing cache to an empty temp dir: a developer's real
  // `~/.cache/watchtower` pricing cache would otherwise decide whether the scan
  // reaches the network, so these cases behaved differently on CI.
  const originalCacheDir = process.env['WATCHTOWER_CACHE_DIR']
  let pricingCacheDir = ''

  beforeEach(() => {
    pricingCacheDir = mkdtempSync(join(tmpdir(), 'watchtower-scan-duration-'))
    process.env['WATCHTOWER_CACHE_DIR'] = pricingCacheDir
  })

  afterEach(() => {
    if (originalCacheDir === undefined) delete process.env['WATCHTOWER_CACHE_DIR']
    else process.env['WATCHTOWER_CACHE_DIR'] = originalCacheDir
    removeTempDir(pricingCacheDir, 'watchtower-scan-duration-')
    pricingCacheDir = ''
  })

  /**
   * A 503 is a real answer, not a transient fetch error, so the pricing load
   * falls back to the snapshot at once. A thrown fetch would be retried on the
   * TestClock schedule, which these cases never advance.
   */
  function scanFetchLayer(): Layer.Layer<HttpFetch> {
    return HttpFetch.layerWithFetch(statusFetch(503))
  }

  function testEnv(): ReturnType<typeof appConfigWithValues> {
    return appConfigWithValues({
      vercelGatewayApiKey: null,
      pricingCacheTtlMs: Infinity,
    })
  }

  function lifetimeOptions(): { range: { start: Date; end: Date }; provider: string } {
    // Empty-provider filter keeps these unit tests fast + deterministic (no real
    // provider dirs walked) while still exercising pricing + duration filing.
    // Real-filesystem success is already covered by the `#128` oplog test.
    return { range: { start: new Date(0), end: new Date() }, provider: '__wave5-empty-provider__' }
  }

  function provideScanLayers(
    program: Effect.Effect<
      ScanMetadata,
      ScanAbortedError | Error,
      FileSystem.FileSystem | HttpFetch | AppConfig | OperationalLog
    >,
    sink: OperationalLogSink,
  ): Effect.Effect<ScanMetadata, ScanAbortedError | Error> {
    return program.pipe(
      Effect.provide(scanFetchLayer()),
      Effect.provide(testEnv()),
      Effect.provide(OperationalLog.layerWithSink(sink)),
      Effect.provide(TestClock.layer()),
      Effect.provide(NodeFileSystem.layer),
    )
  }

  /** Starts the scan, lets it reach its first asynchronous step, then interrupts it. */
  function interruptStartedScan<A, E>(program: Effect.Effect<A, E>): Effect.Effect<Exit.Exit<A, E>> {
    return Effect.gen(function* () {
      const fiber = yield* Effect.forkChild(program, { startImmediately: true })
      yield* Fiber.interrupt(fiber)
      return yield* Fiber.await(fiber)
    })
  }

  function expectDurationFiled(records: SinkRecord[], outcome: 'success' | 'aborted' | 'failed'): void {
    expect(records).toHaveLength(1)
    expect(records[0]!.event).toBe(SCAN_DURATION_COUNTER)
    expect(records[0]!.fields).toMatchObject({ op: 'scan', outcome })
  }

  it('files success with outcome label via fake sink (TestClock governs Clock)', async () => {
    const { sink, records } = makeFakeSink()
    const program = provideScanLayers(runScan(lifetimeOptions()), sink)
    const metadata = await Effect.runPromise(program)
    expect(metadata.aborted).toBe(false)
    expect(typeof metadata.scanId).toBe('string')
    expect(records[0]!.level).toBe('info')
    // Amount is wall duration ms via Clock.currentTimeMillis (TestClock => virtual,
    // deterministic 0 without concurrent adjust — proves Clock, not Date.now).
    expect(typeof records[0]!.fields['count']).toBe('number')
    expect(Number(records[0]!.fields['count'])).toBeGreaterThanOrEqual(0)
    // Outcome labels only (no payloads, no paths); `outcome` is a
    // closed-vocabulary allowlisted field, so the label survives the sanitizer —
    // this test proves the counter SEAM (it uses a fake sink and therefore
    // bypasses `sanitizeOperationalRecord`); file-level survival is covered in
    // `tests/operational-log.test.ts`.
    expectDurationFiled(records, 'success')
  })

  it('files aborted with outcome label via fake sink when the scan fiber is interrupted', async () => {
    const { sink, records } = makeFakeSink()
    const program = provideScanLayers(
      runScan(lifetimeOptions(), undefined, () => Effect.void),
      sink,
    )
    const exit = await Effect.runPromise(interruptStartedScan(program))
    expect(Exit.isFailure(exit) && Cause.hasInterruptsOnly(exit.cause)).toBe(true)
    expectDurationFiled(records, 'aborted')
  })

  it('files failed with outcome label when the scan dies (defect stays in Cause)', async () => {
    const { sink, records } = makeFakeSink()
    // Omit AppConfig on purpose: `loadPricingEffect` dies with a missing-service defect (the seeded cache file
    // makes that happen even where the TTL is read lazily). `onExit` still files `failed` (defects are read for the
    // label, never converted).
    writeFileSync(join(pricingCacheDir, 'litellm-pricing.json'), JSON.stringify({ timestamp: 0, data: {} }))
    const program = runScan(lifetimeOptions()).pipe(
      Effect.provide(scanFetchLayer()),
      Effect.provide(OperationalLog.layerWithSink(sink)),
      Effect.provide(TestClock.layer()),
      Effect.provide(NodeFileSystem.layer),
    )
    const exit = await Reflect.apply(Effect.runPromise, undefined, [Effect.exit(program)])
    expect(exit._tag).toBe('Failure')
    expectDurationFiled(records, 'failed')
  })

  it('a throwing sink never breaks success or abort (never-throw in fibers)', async () => {
    const throwing: OperationalLogSink = {
      emit: () => {
        throw new Error('sink boom')
      },
    }
    const okProgram = provideScanLayers(runScan(lifetimeOptions()), throwing)
    await expect(Effect.runPromise(okProgram)).resolves.toMatchObject({ aborted: false })

    const abortProgram = provideScanLayers(
      runScan(lifetimeOptions(), undefined, () => Effect.void),
      throwing,
    )
    const exit = await Effect.runPromise(interruptStartedScan(abortProgram))
    expect(Exit.isFailure(exit) && Cause.hasInterruptsOnly(exit.cause)).toBe(true)
  })
})

type Responder = (transport: ControlledTransport, call: ControlledCall, index: number) => void

const echoResponder: Responder = (transport, call, index) => {
  transport.resolveCall(index, { tag: call.tag, payload: call.payload })
}

function makeClient(responder: Responder = echoResponder, onFake?: (fake: ControlledWorker) => void) {
  const controlled = makeControlledDbWorker(responder, fake => onFake?.(fake))
  return { ...controlled, fakes: controlled.workers }
}

async function startClient(client: DbWorkerClient, transport: ControlledTransport): Promise<void> {
  transport.resolveReady()
  await client.ready
}

describe('DbWorkerClient logical transport behavior', () => {
  it('resolves concurrent requests to the right caller', async () => {
    const { client, transports } = makeClient()
    await startClient(client, transports[0]!)
    const [a, b] = await Promise.all([client.call(overviewCall('today')), client.call(currencyGetCall)])
    expect(a).toEqual({ tag: 'overview:query', payload: { scope: { period: 'today' } } })
    expect(b).toEqual({ tag: 'currency:get', payload: undefined })
    await client.terminate()
  })

  it('rejects when the worker reports an op error', async () => {
    const { client, transports } = makeClient((transport, _call, index) => {
      transport.rejectCall(index, new Error('boom'))
    })
    await startClient(client, transports[0]!)
    await expect(client.call(addAliasCall(''))).rejects.toThrow('boom')
    await client.terminate()
  })

  it('routes worker broadcasts to event listeners', async () => {
    const { client, transports } = makeClient()
    await startClient(client, transports[0]!)
    const seen: DbWorkerEvent[] = []
    client.onEvent(event => {
      seen.push(event)
    })
    transports[0]!.emitEvent({ event: 'store:changed', metadata: { portedFiles: 1 } })
    expect(seen).toEqual([{ event: 'store:changed', metadata: { portedFiles: 1 } }])
    await client.terminate()
  })

  it('rejects in-flight requests and respawns after a live worker exits', async () => {
    const spawn = vi.fn()
    const { client, fakes, transports } = makeClient(
      (transport, call, index) => {
        if (call.tag === 'overview:query') return
        echoResponder(transport, call, index)
      },
      () => {
        spawn()
      },
    )
    expect(spawn).toHaveBeenCalledTimes(1)
    await startClient(client, transports[0]!)
    const pending = client.call(overviewCall())
    fakes[0]!.emit('exit', 1)
    await expect(pending).rejects.toThrow(/exited unexpectedly/)
    // Backoff (Wave 7 §4.4): the first post-ready crash respawns fast
    // (~0.8–1.2s jittered), not synchronously — wait out the Clock delay.
    await vi.waitFor(() => expect(spawn).toHaveBeenCalledTimes(2), { timeout: 5000 })
    // The respawned worker serves new requests once it is ready.
    transports[1]!.resolveReady()
    await expect(client.call(currencyGetCall)).resolves.toEqual({ tag: 'currency:get', payload: undefined })
    await client.terminate()
  })

  it('resolves ready on the boot handshake', async () => {
    const { client, transports } = makeClient()
    await startClient(client, transports[0]!)
    await client.terminate()
  })

  it('notifies replacement readiness once without replaying a possibly committed write', async () => {
    let committed = 0
    const { client, fakes, transports } = makeClient((transport, call, index) => {
      if (call.tag === 'models:addAlias') committed += 1
      else transport.resolveCall(index, committed)
    })
    const replaced = vi.fn()
    const removed = vi.fn()
    client.onReplaced(replaced)
    client.onReplaced(removed)()
    await startClient(client, transports[0]!)
    expect(replaced).not.toHaveBeenCalled()
    const write = client.call(addAliasCall('raw'))
    await vi.waitFor(() => expect(committed).toBe(1))
    fakes[0]!.emit('exit', 1)
    await expect(write).rejects.toThrow('exited unexpectedly')
    await vi.waitFor(() => expect(fakes).toHaveLength(2), { timeout: 5000 })
    expect(replaced).not.toHaveBeenCalled()
    transports[1]!.resolveReady()
    await client.ready
    expect(replaced).toHaveBeenCalledTimes(1)
    expect(removed).not.toHaveBeenCalled()
    await expect(client.call(currencyGetCall)).resolves.toBe(1)
    expect(committed).toBe(1)
    await client.terminate()
  })

  it('never respawns a worker that failed to boot and rejects with its error', async () => {
    const spawn = vi.fn()
    const { client, fakes, transports } = makeClient(echoResponder, () => {
      spawn()
    })
    transports[0]!.rejectReady(new Error('cannot open ledger.db'))
    await expect(client.ready).rejects.toThrow('cannot open ledger.db')
    const pending = client.call(overviewCall())
    fakes[0]!.emit('exit', 1)
    await expect(pending).rejects.toThrow('cannot open ledger.db')
    // No hot loop: a worker that never lived is not recreated.
    expect(spawn).toHaveBeenCalledTimes(1)
    await client.terminate()
  })

  it('settles ready on a pre-boot thread error without respawning', async () => {
    const spawn = vi.fn()
    const { client, fakes } = makeClient(echoResponder, () => {
      spawn()
    })
    fakes[0]!.emit('error', new Error('thread blew up during init'))
    await expect(client.ready).rejects.toThrow('thread blew up during init')
    fakes[0]!.emit('exit', 1)
    // The exit that follows a failed boot must not recreate the worker.
    expect(spawn).toHaveBeenCalledTimes(1)
    await client.terminate()
  })

  it.each([false, true])('settles opaque thread errors safely when ready is %s', async becameReady => {
    const { client, fakes, transports } = makeClient(() => {})
    const worker = fakes[0]!
    const transport = transports[0]!
    try {
      if (becameReady) {
        transport.resolveReady()
        await client.ready
      }
      const ready = becameReady
        ? Promise.resolve()
        : expect(client.ready).rejects.toThrow('The database worker failed.')
      const pending = expect(client.call(overviewCall())).rejects.toThrow('The database worker failed.')
      expect(() => worker.emit('error', Object.create(null))).not.toThrow()
      await Promise.all([ready, pending])
      worker.emit('exit', 1)
      if (!becameReady) expect(fakes).toHaveLength(1)
    } finally {
      await client.terminate()
    }
  })

  it('coalesces identical concurrent reads into one execution', async () => {
    const { client, transports } = makeClient()
    await startClient(client, transports[0]!)
    const first = client.call(overviewCall('today'))
    const second = client.call(overviewCall('today'))
    expect(second).toBe(first)
    const [a, b] = await Promise.all([first, second])
    expect(transports[0]!.calls).toHaveLength(1)
    expect(a).toEqual(b)
    await client.terminate()
  })

  it('bounds distinct logical requests, reuses shared-read admission, and releases on success or error', async () => {
    const { client, transports } = makeClient(() => {})
    const transport = transports[0]!
    await startClient(client, transport)
    const sharedRead = client.call(overviewCall('today'))
    const observer = Effect.runFork(Effect.tryPromise({ try: () => sharedRead, catch: cause => cause }))
    await Effect.runPromise(Fiber.interrupt(observer))
    const writes = Array.from({ length: DB_WORKER_REQUEST_CAPACITY - 1 }, (_, index) =>
      client.call(addAliasCall(`alias-${index}`)),
    )
    await vi.waitFor(() => expect(transport.calls).toHaveLength(DB_WORKER_REQUEST_CAPACITY))

    expect(client.call(overviewCall('today'))).toBe(sharedRead)
    await expect(client.call(addAliasCall('over-capacity'))).rejects.toThrow(
      'too many outstanding database worker requests',
    )
    expect(transport.calls).toHaveLength(DB_WORKER_REQUEST_CAPACITY)

    transport.resolveCall(0, 'shared result')
    await expect(sharedRead).resolves.toBe('shared result')
    const afterSuccess = client.call(addAliasCall('after-success'))
    await vi.waitFor(() => expect(transport.calls).toHaveLength(DB_WORKER_REQUEST_CAPACITY + 1))

    transport.rejectCall(1, new Error('write failed'))
    await expect(writes[0]).rejects.toThrow('write failed')
    const afterError = client.call(addAliasCall('after-error'))
    await vi.waitFor(() => expect(transport.calls).toHaveLength(DB_WORKER_REQUEST_CAPACITY + 2))

    for (let index = 2; index < transport.calls.length; index++) transport.resolveCall(index, null)
    await Promise.all([...writes.slice(1), afterSuccess, afterError])
    await client.terminate()
  })

  it('keeps scan abort available at ordinary capacity and coalesces concurrent aborts', async () => {
    const { client, transports } = makeClient(() => {})
    const transport = transports[0]!
    await startClient(client, transport)
    const requests = Array.from({ length: DB_WORKER_REQUEST_CAPACITY }, (_, index) =>
      client.call(addAliasCall(`alias-${index}`)),
    )
    await vi.waitFor(() => expect(transport.calls).toHaveLength(DB_WORKER_REQUEST_CAPACITY))

    const firstAbort = client.call(scanAbortCall)
    const secondAbort = client.call(scanAbortCall)
    await vi.waitFor(() => expect(transport.calls).toHaveLength(DB_WORKER_REQUEST_CAPACITY + 1))
    expect(transport.calls.filter(request => request.tag === 'scan:abort')).toHaveLength(1)
    const abortIndex = transport.calls.findIndex(request => request.tag === 'scan:abort')
    transport.resolveCall(abortIndex, null)
    await expect(Promise.all([firstAbort, secondAbort])).resolves.toEqual([null, null])
    await expect(client.call(addAliasCall('still-full'))).rejects.toThrow(
      'too many outstanding database worker requests',
    )

    for (let index = 0; index < DB_WORKER_REQUEST_CAPACITY; index++) transport.resolveCall(index, null)
    await Promise.all(requests)
    await client.terminate()
  })

  it('bounds requests waiting behind recovery and releases them after replacement readiness', async () => {
    const { client, fakes, transports } = makeClient((transport, call, index) => {
      if (call.tag !== 'scan:abort') echoResponder(transport, call, index)
    })
    const retiringWorker = fakes[0]!
    const retiringTransport = transports[0]!
    retiringTransport.resolveReady()
    await client.ready

    let finishTermination!: (exitCode: number) => void
    const termination = new Promise<number>(resolve => (finishTermination = resolve))
    const terminate = vi.spyOn(retiringWorker, 'terminate').mockReturnValue(termination)
    const abort = Effect.runPromise(client.scanAbortEffect(1, 5_000)).catch(() => undefined)
    await vi.waitFor(() => expect(terminate).toHaveBeenCalledTimes(1))

    const queued = Array.from({ length: DB_WORKER_REQUEST_CAPACITY }, (_, index) =>
      client.call(addAliasCall(`queued-${index}`)),
    )
    await expect(client.call(addAliasCall('over-capacity'))).rejects.toThrow(
      'too many outstanding database worker requests',
    )
    expect(retiringTransport.calls).toHaveLength(1)

    finishTermination(0)
    await vi.waitFor(() => expect(transports).toHaveLength(2))
    const replacement = transports[1]!
    replacement.resolveReady()
    await abort
    await Promise.all(queued)
    expect(replacement.calls).toHaveLength(DB_WORKER_REQUEST_CAPACITY)
    await client.shutdown()
  })

  it('keeps graceful shutdown available at ordinary request capacity', async () => {
    const { client, transports } = makeClient(() => {})
    const transport = transports[0]!
    await startClient(client, transport)
    const requests = Array.from({ length: DB_WORKER_REQUEST_CAPACITY }, (_, index) =>
      client.call(addAliasCall(`alias-${index}`)),
    )
    await vi.waitFor(() => expect(transport.calls).toHaveLength(DB_WORKER_REQUEST_CAPACITY))
    const settled = Promise.all(requests.map(request => request.catch(error => error)))

    const closing = client.shutdown(0)
    await vi.waitFor(() => expect(transport.calls).toHaveLength(DB_WORKER_REQUEST_CAPACITY + 1))
    expect(transport.calls.at(-1)).toMatchObject({ tag: 'worker:shutdown' })
    transport.resolveCall(DB_WORKER_REQUEST_CAPACITY, null)
    await closing
    const failures = await settled
    expect(failures.every(error => error instanceof Error && error.message === 'data worker shut down')).toBe(true)
  })

  it('releases admission when the transport rejects a logical request', async () => {
    const { client, transports } = makeClient((transport, call, index) => {
      if (index === 0) transport.rejectCall(index, new Error('send failed'))
      else echoResponder(transport, call, index)
    })
    const transport = transports[0]!
    await startClient(client, transport)
    await expect(client.call(addAliasCall('first'))).rejects.toThrow('send failed')
    const next = client.call(addAliasCall('second'))
    await expect(next).resolves.toEqual({ tag: 'models:addAlias', payload: { model: 'second', aliasOf: 'target' } })
    await client.terminate()
  })

  it('keeps one coalesced flight while retrying reads overtaken by multiple mutations', async () => {
    const { client, transports } = makeClient(() => {})
    const transport = transports[0]!
    await startClient(client, transport)
    const first = client.call(overviewCall('today'))
    expect(client.call(overviewCall('today'))).toBe(first)
    await vi.waitFor(() => expect(transport.calls).toHaveLength(1))
    transport.emitEvent({ event: 'config:changed' })
    transport.emitEvent({ event: 'store:changed', metadata: {} })
    transport.resolveCall(0, 'stale snapshot')
    await vi.waitFor(() => expect(transport.calls).toHaveLength(2))
    expect(client.call(overviewCall('today'))).toBe(first)

    transport.emitEvent({ event: 'config:changed' })
    transport.resolveCall(1, 'also stale')
    await vi.waitFor(() => expect(transport.calls).toHaveLength(3))
    expect(client.call(overviewCall('today'))).toBe(first)

    transport.resolveCall(2, 'current snapshot')
    await expect(first).resolves.toBe('current snapshot')
    expect(transport.calls.map(call => call.tag)).toEqual(['overview:query', 'overview:query', 'overview:query'])
    await client.terminate()
  })

  it('does not resolve an in-flight read with data from before ledger reset', async () => {
    const { client, transports } = makeClient(() => {})
    const transport = transports[0]!
    await startClient(client, transport)
    const pending = client.call(overviewCall('today'))
    await vi.waitFor(() => expect(transport.calls).toHaveLength(1))
    transport.emitEvent({ event: 'ledger:reset' })
    transport.resolveCall(0, { source: 'before-clear' })
    await vi.waitFor(() => expect(transport.calls).toHaveLength(2))
    transport.resolveCall(1, { source: 'after-clear' })

    await expect(pending).resolves.toEqual({ source: 'after-clear' })
    await client.terminate()
  })

  it('retries with the original cloned query payload after the caller mutates it', async () => {
    const { client, transports } = makeClient(() => {})
    const transport = transports[0]!
    await startClient(client, transport)
    const scope: OverviewScope = { period: 'today' }
    const pending = client.call(overviewCall(scope))
    await vi.waitFor(() => expect(transport.calls).toHaveLength(1))
    scope.period = 'week'
    transport.emitEvent({ event: 'config:changed' })
    transport.resolveCall(0, 'stale')
    await vi.waitFor(() => expect(transport.calls).toHaveLength(2))

    expect(transport.calls[1]!.payload).toEqual({ scope: { period: 'today' } })
    transport.resolveCall(1, 'current')
    await expect(pending).resolves.toBe('current')
    await client.terminate()
  })

  it('does not retry a failed read after a mutation event', async () => {
    const { client, transports } = makeClient(() => {})
    const transport = transports[0]!
    await startClient(client, transport)
    const pending = client.call(overviewCall('today'))
    await vi.waitFor(() => expect(transport.calls).toHaveLength(1))
    transport.emitEvent({ event: 'config:changed' })
    transport.rejectCall(0, new Error('read failed'))
    await expect(pending).rejects.toThrow('read failed')
    expect(transport.calls).toHaveLength(1)
    await client.terminate()
  })

  it('does not send an invalidated retry after shutdown starts', async () => {
    const { client, transports } = makeClient(() => {})
    const transport = transports[0]!
    await startClient(client, transport)
    const pending = client.call(overviewCall('today'))
    await vi.waitFor(() => expect(transport.calls).toHaveLength(1))
    transport.emitEvent({ event: 'config:changed' })

    const closing = client.shutdown()
    await vi.waitFor(() => expect(transport.calls).toHaveLength(2))
    transport.resolveCall(0, 'stale snapshot')
    await expect(pending).rejects.toThrow('data worker shut down')
    expect(transport.calls.map(call => call.tag)).toEqual(['overview:query', 'worker:shutdown'])
    transport.resolveCall(1, null)
    await closing
  })

  it('does not resume a request queued behind recovery after shutdown, but still sends shutdown', async () => {
    const { client, transports } = makeClient(() => {})
    transports[0]!.resolveReady()
    await client.ready
    const abort = Effect.runPromise(client.scanAbortEffect(1, 5_000)).catch(() => undefined)
    await vi.waitFor(() => expect(transports).toHaveLength(2))

    const queuedRead = client.call(overviewCall('today'))
    const closing = client.shutdown()
    transports[1]!.resolveReady()
    await abort
    await vi.waitFor(() => expect(transports[1]!.calls).toHaveLength(1))
    expect(transports[1]!.calls).toMatchObject([{ tag: 'worker:shutdown' }])
    transports[1]!.resolveCall(0, null)

    await expect(queuedRead).rejects.toThrow('data worker shut down')
    await closing
  })

  it('does not coalesce distinct payloads or writes', async () => {
    const { client, transports } = makeClient()
    await startClient(client, transports[0]!)
    await Promise.all([
      client.call(overviewCall('today')),
      client.call(overviewCall('week')),
      client.call(scanStartCall),
      client.call(scanStartCall),
    ])
    expect(transports[0]!.calls).toHaveLength(4)
    await client.terminate()
  })

  it('shutdown asks the worker to close and terminates the thread', async () => {
    const { client, transports } = makeClient()
    transports[0]!.resolveReady()
    const closing = client.shutdown()
    await vi.waitFor(() => expect(transports[0]!.calls).toHaveLength(1))
    transports[0]!.resolveCall(0, null)
    await closing
    expect(transports[0]!.calls[0]).toMatchObject({ tag: 'worker:shutdown' })
    await expect(client.call(currencyGetCall)).rejects.toThrow(/shut down|unavailable/)
  })
})

describe('DbWorkerClient shutdown deadline (Effect Clock, §5.1)', () => {
  it('a hanging graceful ack resolves after the Clock deadline and terminates exactly once', async () => {
    const timeoutMs = 2000
    // Hanging responder: the graceful `shutdown` ack never arrives.
    const { client, fakes, transports } = makeClient(() => {})
    const worker = fakes[0]!
    transports[0]!.resolveReady()
    await client.ready
    const terminateSpy = vi.spyOn(worker, 'terminate')
    const pending = client.call(currencyGetCall)
    const rejected = expect(pending).rejects.toThrow('data worker shut down')
    await Effect.runPromise(
      Effect.gen(function* () {
        const fiber = yield* Effect.forkChild(client.shutdownEffect(timeoutMs))
        yield* TestClock.adjust(timeoutMs)
        yield* Fiber.join(fiber)
      }).pipe(Effect.provide(TestClock.layer())),
    )
    await rejected
    // The in-flight read went out first; the graceful close op follows it.
    expect(transports[0]!.calls).toContainEqual(expect.objectContaining({ tag: 'worker:shutdown' }))
    expect(terminateSpy).toHaveBeenCalledTimes(1)
    // The Promise entry point stays idempotent on top: no second terminate.
    await client.shutdown()
    expect(terminateSpy).toHaveBeenCalledTimes(1)
    await expect(client.call(currencyGetCall)).rejects.toThrow(/shut down|unavailable/)
  })

  it('a graceful ack wins the deadline without advancing the clock', async () => {
    const { client, fakes, transports } = makeClient()
    const worker = fakes[0]!
    transports[0]!.resolveReady()
    await client.ready
    const terminateSpy = vi.spyOn(worker, 'terminate')
    const shutdown = Effect.runPromise(client.shutdownEffect(2000).pipe(Effect.provide(TestClock.layer())))
    await vi.waitFor(() => expect(transports[0]!.calls).toHaveLength(1))
    transports[0]!.resolveCall(0, null)
    await shutdown
    expect(transports[0]!.calls[0]).toMatchObject({ tag: 'worker:shutdown' })
    expect(terminateSpy).toHaveBeenCalledTimes(1)
  })

  it('still resolves when the graceful send itself fails (no live worker)', async () => {
    const { client, fakes, transports } = makeClient()
    const worker = fakes[0]!
    // Boot failure, never lived: the exit leaves no worker behind.
    transports[0]!.rejectReady(new Error('cannot open ledger.db'))
    await expect(client.ready).rejects.toThrow('cannot open ledger.db')
    worker.emit('exit', 1)
    const terminateSpy = vi.spyOn(worker, 'terminate')
    // `send('shutdown')` rejects (no worker) — teardown still runs, shutdown still resolves.
    await expect(client.shutdown()).resolves.toBeUndefined()
    expect(terminateSpy).not.toHaveBeenCalled()
    await expect(client.shutdown()).resolves.toBeUndefined()
  })
})

describe('DbWorkerClient crash-respawn backoff (Wave 7 §4.4, TestClock)', () => {
  it('restarts the streak on the first crash and after sustained health', () => {
    const now = 1_000_000
    expect(nextRespawnAttempt(0, now, null)).toBe(1)
    // Rapid follow-up crashes keep counting up the streak.
    expect(nextRespawnAttempt(1, now + 1_000, now)).toBe(2)
    expect(nextRespawnAttempt(4, now + 5_000, now)).toBe(5)
    // A worker that stayed up past the quiet period clears the streak.
    expect(nextRespawnAttempt(7, now + RESPAWN_BACKOFF_RESET_AFTER_MS + 1, now)).toBe(1)
    // Exactly at the boundary still counts — reset needs MORE than quiet.
    expect(nextRespawnAttempt(7, now + RESPAWN_BACKOFF_RESET_AFTER_MS, now)).toBe(8)
  })

  it.each(['shutdown', 'terminate'] as const)(
    'interrupts and joins the exit-callback backoff during client %s',
    async teardown => {
      vi.useFakeTimers()
      const spawn = vi.fn()
      const { client, fakes, transports } = makeClient(echoResponder, () => {
        spawn()
      })

      try {
        const worker = fakes[0]
        if (!worker) throw new Error('initial fake worker was not created')
        transports[0]!.resolveReady()
        await client.ready
        worker.emit('exit', 1)
        await vi.advanceTimersByTimeAsync(0)
        expect(vi.getTimerCount()).toBeGreaterThan(0)
        expect(spawn).toHaveBeenCalledTimes(1)

        await client[teardown]()

        expect(spawn).toHaveBeenCalledTimes(1)
        await vi.advanceTimersByTimeAsync(0)
        expect(vi.getTimerCount()).toBe(0)
        await vi.advanceTimersByTimeAsync(40_000)
        expect(spawn).toHaveBeenCalledTimes(1)
      } finally {
        await client.terminate()
        vi.useRealTimers()
      }
    },
  )

  it('interrupts the exit-callback backoff when shutdownEffect is itself interrupted', async () => {
    vi.useFakeTimers()
    const spawn = vi.fn()
    const { client, fakes, transports } = makeClient(echoResponder, () => {
      spawn()
    })

    try {
      const worker = fakes[0]
      if (!worker) throw new Error('initial fake worker was not created')
      transports[0]!.resolveReady()
      await client.ready
      worker.emit('exit', 1)
      await vi.advanceTimersByTimeAsync(0)
      expect(vi.getTimerCount()).toBeGreaterThan(0)
      expect(spawn).toHaveBeenCalledTimes(1)

      const shutdown = Effect.runFork(client.shutdownEffect())
      await Effect.runPromise(Fiber.interrupt(shutdown))

      await vi.advanceTimersByTimeAsync(0)
      expect(vi.getTimerCount()).toBe(0)
      await vi.advanceTimersByTimeAsync(40_000)
      expect(spawn).toHaveBeenCalledTimes(1)
    } finally {
      await client.terminate()
      vi.useRealTimers()
    }
  })

  it('grows exponentially with jitter bounds and caps at tens of seconds', async () => {
    const nominal = (attempt: number): number =>
      Math.min(RESPAWN_BACKOFF_BASE_MS * 2 ** (attempt - 1), RESPAWN_BACKOFF_CAP_MS)
    for (const attempt of [1, 2, 3, 4, 5, 6, 8, 12]) {
      const ms: number = Duration.toMillis(await Effect.runPromise(respawnBackoffDelayForAttempt(attempt)))
      const expected: number = nominal(attempt)
      expect(ms).toBeGreaterThanOrEqual(expected * 0.8)
      expect(ms).toBeLessThanOrEqual(expected * 1.2)
    }
    // Past the knee the delay pins to the cap band, never minutes of dead UI.
    const capped: number = Duration.toMillis(await Effect.runPromise(respawnBackoffDelayForAttempt(20)))
    expect(capped).toBeGreaterThanOrEqual(RESPAWN_BACKOFF_CAP_MS * 0.8)
    expect(capped).toBeLessThanOrEqual(RESPAWN_BACKOFF_CAP_MS * 1.2)
  })
})

/** Records each crash-respawn delay the default backoff draws, so a test can
 * await that exact sleep on the TestClock and check its band. */
const recordRespawnDelays = Effect.gen(function* () {
  const delays = yield* Queue.unbounded<number>()
  const respawnDelay = (attempt: number) =>
    respawnBackoffDelayForAttempt(attempt).pipe(Effect.tap(delay => Queue.offer(delays, Duration.toMillis(delay))))
  return { delays, respawnDelay }
})

const nominalRespawnDelay = (attempt: number): number =>
  Math.min(RESPAWN_BACKOFF_BASE_MS * 2 ** (attempt - 1), RESPAWN_BACKOFF_CAP_MS)

/** Crash the live worker and return the backoff it waits, once that sleep is registered. */
const crashAndAwaitBackoff = (
  worker: ControlledWorker,
  delays: Queue.Queue<number>,
  sleeps: SleepObserver,
): Effect.Effect<number> =>
  Effect.gen(function* () {
    worker.emit('exit', 1)
    const delay = yield* Queue.take(delays)
    yield* sleeps.awaitSleep(delay)
    return delay
  })

/** Release the backoff, then make the respawned worker ready and wait until it serves. */
const respawnReady = (fake: ControlledDbWorker, delay: number): Effect.Effect<void> =>
  Effect.gen(function* () {
    const spawned = fake.workers.length
    yield* TestClock.adjust(delay)
    yield* Effect.promise(() => vi.waitFor(() => expect(fake.workers).toHaveLength(spawned + 1)))
    const replaced = new Promise<void>(resolve => fake.client.onReplaced(resolve))
    fake.transports[spawned]!.resolveReady()
    yield* Effect.promise(() => replaced)
  })

describe('DbWorkerClient crash-respawn on the supervisor (TestClock)', () => {
  effectIt.effect(
    'sleeps on the TestClock: no respawn before the drawn delay, which lands within 0.8x–1.2x nominal',
    () =>
      observeSleeps(sleeps =>
        Effect.gen(function* () {
          const { delays, respawnDelay } = yield* recordRespawnDelays
          const fake = yield* makeScopedControlledDbWorker(echoResponder, undefined, { respawnDelay })
          fake.transports[0]!.resolveReady()
          yield* Effect.promise(() => fake.client.ready)

          const delay = yield* crashAndAwaitBackoff(fake.workers[0]!, delays, sleeps)
          expect(delay).toBeGreaterThanOrEqual(nominalRespawnDelay(1) * 0.8)
          expect(delay).toBeLessThanOrEqual(nominalRespawnDelay(1) * 1.2)
          yield* TestClock.adjust(delay - 1)
          expect(fake.workers).toHaveLength(1)
          yield* respawnReady(fake, 1)
          expect(fake.workers).toHaveLength(2)
        }),
      ),
  )

  effectIt.effect('backs a deep streak off toward the cap band on the TestClock', () =>
    observeSleeps(sleeps =>
      Effect.gen(function* () {
        const { delays, respawnDelay } = yield* recordRespawnDelays
        const fake = yield* makeScopedControlledDbWorker(echoResponder, undefined, { respawnDelay })
        fake.transports[0]!.resolveReady()
        yield* Effect.promise(() => fake.client.ready)
        // Four rapid crashes build the streak; the fifth waits attempt 5's backoff.
        for (let attempt = 1; attempt <= 4; attempt++) {
          const delay = yield* crashAndAwaitBackoff(fake.workers.at(-1)!, delays, sleeps)
          yield* respawnReady(fake, delay)
        }
        const delay = yield* crashAndAwaitBackoff(fake.workers.at(-1)!, delays, sleeps)
        // Attempt 5: nominal 16s, so the draw lands in 12.8s–19.2s.
        expect(delay).toBeGreaterThanOrEqual(nominalRespawnDelay(5) * 0.8)
        expect(delay).toBeLessThanOrEqual(nominalRespawnDelay(5) * 1.2)
        yield* TestClock.adjust(delay - 1)
        expect(fake.workers).toHaveLength(5)
        yield* respawnReady(fake, 1)
        expect(fake.workers).toHaveLength(6)
      }),
    ),
  )

  effectIt.effect('uses Effect Clock time when deciding whether to reset the crash streak', () =>
    observeSleeps(sleeps =>
      Effect.gen(function* () {
        const { delays, respawnDelay } = yield* recordRespawnDelays
        yield* TestClock.setTime(1_000_000)
        const fake = yield* makeScopedControlledDbWorker(echoResponder, undefined, { respawnDelay })
        fake.transports[0]!.resolveReady()
        yield* Effect.promise(() => fake.client.ready)

        yield* respawnReady(fake, yield* crashAndAwaitBackoff(fake.workers[0]!, delays, sleeps))
        // Sustained health past the reset window on the TestClock: the next
        // crash counts as attempt 1 again (attempt 2 would wait 1.6s–2.4s).
        yield* TestClock.adjust(RESPAWN_BACKOFF_RESET_AFTER_MS + 1)
        const delay = yield* crashAndAwaitBackoff(fake.workers[1]!, delays, sleeps)
        expect(delay).toBeLessThanOrEqual(nominalRespawnDelay(1) * 1.2)
        yield* respawnReady(fake, delay)
        expect(fake.workers).toHaveLength(3)
      }),
    ),
  )

  effectIt.effect('skips the respawn when torn down during the backoff window', () =>
    observeSleeps(sleeps =>
      Effect.gen(function* () {
        const { delays, respawnDelay } = yield* recordRespawnDelays
        const fake = yield* makeScopedControlledDbWorker(echoResponder, undefined, { respawnDelay })
        fake.transports[0]!.resolveReady()
        yield* Effect.promise(() => fake.client.ready)

        yield* crashAndAwaitBackoff(fake.workers[0]!, delays, sleeps)
        yield* TestClock.adjust(100)
        yield* fake.client.shutdownEffect()
        yield* TestClock.adjust(40_000)
        expect(fake.workers).toHaveLength(1)
      }),
    ),
  )
})

describe('DbWorkerContext cadence jitter (Wave 7 §4.4)', () => {
  it('spaces repeat ticks within ±20% of the preset and holds the nominal count', async () => {
    vi.useFakeTimers()
    const dir = tempDataDir()
    const init = { dbPath: join(dir, 'ledger.db'), dataDir: dir, cacheDir: join(dir, 'cache') }
    let runtime: EngineRuntime | null = null
    let workerContext: DbWorkerContext | null = null
    const tickTimes: number[] = []
    try {
      runtime = openEngineRuntime(init.dbPath)
      workerContext = new DbWorkerContext(init, () => {}, { runtime })
      const triggerScan = vi
        .spyOn(
          workerContext as unknown as { triggerBackgroundScanEffect: () => Effect.Effect<void> },
          'triggerBackgroundScanEffect',
        )
        .mockImplementation(() => {
          tickTimes.push(Date.now())
          return Effect.void
        })
      await workerContext.dispatch('cadence:set', ['30s'])
      await vi.advanceTimersByTimeAsync(300_000)
      // Every repeat gap is one independent jittered draw in [24s, 36s]
      // (`Date` is real-walled under these fake timers, so gaps only —
      // absolute first-tick exactness is the pre-existing timing test's job).
      expect(tickTimes.length).toBeGreaterThan(1)
      for (let i = 1; i < tickTimes.length; i++) {
        const gap = tickTimes[i]! - tickTimes[i - 1]!
        expect(gap).toBeGreaterThanOrEqual(24_000)
        expect(gap).toBeLessThanOrEqual(36_000)
      }
      // Closed-loop nominal rate: ~10 ticks per 300s (renewal std < 0.4, so
      // [8, 12] is wide). `fixed+jittered` fails this (catch-up ticks ≈ 22);
      // `spaced+jittered` holds it — the carrier verdict in `context.ts`.
      expect(tickTimes.length).toBeGreaterThanOrEqual(8)
      expect(tickTimes.length).toBeLessThanOrEqual(12)
      expect(triggerScan.mock.calls.length).toBe(tickTimes.length)
    } finally {
      try {
        await workerContext?.close()
      } finally {
        try {
          await runtime?.dispose()
        } finally {
          try {
            removeTempDir(dir, 'watchtower-dbworker-')
          } finally {
            vi.useRealTimers()
          }
        }
      }
    }
  })

  it('samples the jittered spaced schedule: bounded ±20%, mean ≈ nominal', async () => {
    const ms: number = 30_000
    const schedule = Schedule.spaced(ms).pipe(Schedule.jittered)
    const delays: number[] = await Effect.runPromise(
      Effect.gen(function* () {
        const step = yield* Schedule.toStep(schedule)
        const out: number[] = []
        for (let i = 0; i < 100; i++) out.push(Duration.toMillis((yield* Effect.orDie(step(0, undefined)))[1]))
        return out
      }),
    )
    for (const delay of delays) {
      expect(delay).toBeGreaterThanOrEqual(ms * 0.8)
      expect(delay).toBeLessThanOrEqual(ms * 1.2)
    }
    const mean: number = delays.reduce((a: number, b: number) => a + b, 0) / delays.length
    expect(mean).toBeGreaterThanOrEqual(ms * 0.95)
    expect(mean).toBeLessThanOrEqual(ms * 1.05)
  })
})
