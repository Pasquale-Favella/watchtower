import type { OverviewPeriod, OverviewScope } from '@watchtower/shared/schemas/overview'
import type * as Duration from 'effect/Duration'
import * as Effect from 'effect/Effect'
import type * as Scope from 'effect/Scope'

import {
  DbWorkerClient,
  type DbWorkerPort,
  type DbWorkerTransport,
  type DbWorkerTransportCallbacks,
  type DbWorkerTransportFactory,
} from '../src/platform/electron/workers/client.js'
import type { DbWorkerData } from '../src/platform/electron/workers/protocol.js'
import type { DbWorkerCall, DbWorkerTag } from '../src/platform/electron/workers/rpc-operations.js'

/** Typed calls the supervisor tests send. */
export const overviewCall = (period: OverviewPeriod | OverviewScope = 'today'): DbWorkerCall<'overview:query'> => ({
  tag: 'overview:query',
  payload: { scope: typeof period === 'string' ? { period } : period },
})
export const addAliasCall = (model: string): DbWorkerCall<'models:addAlias'> => ({
  tag: 'models:addAlias',
  payload: { model, aliasOf: 'target' },
})
export const currencyGetCall: DbWorkerCall<'currency:get'> = { tag: 'currency:get', payload: undefined }
export const scanStartCall: DbWorkerCall<'scan:start'> = { tag: 'scan:start', payload: {} }
export const scanAbortCall: DbWorkerCall<'scan:abort'> = { tag: 'scan:abort', payload: undefined }

export interface ControlledWorker extends DbWorkerPort {
  readonly listeners: Map<string, Array<(...args: unknown[]) => void>>
  terminationCalls: number
  terminateImpl: () => Promise<unknown>
  emit(event: string, ...args: unknown[]): void
}

export interface ControlledCall {
  readonly tag: DbWorkerTag
  readonly payload: unknown
  readonly resolve: (value: unknown) => void
  readonly reject: (error: Error) => void
}

export interface ControlledTransport extends DbWorkerTransport {
  readonly ready: Promise<void>
  readonly calls: ControlledCall[]
  readonly closeCalls: number
  resolveReady(): void
  rejectReady(error: Error): void
  emitEvent(event: Parameters<DbWorkerTransportCallbacks['onEvent']>[0]): void
  fail(error: Error): void
  resolveCall(index: number, value: unknown): void
  rejectCall(index: number, error: Error): void
}

export interface ControlledDbWorker {
  readonly client: DbWorkerClient
  readonly workers: ControlledWorker[]
  readonly transports: ControlledTransport[]
}

type Responder = (transport: ControlledTransport, call: ControlledCall, index: number) => void

function deferred<A>() {
  let resolve!: (value: A) => void
  let reject!: (reason: unknown) => void
  const promise = new Promise<A>((res, rej) => {
    resolve = res
    reject = rej
  })
  promise.catch(() => {})
  return { promise, resolve, reject }
}

class ControlledWorkerPort implements ControlledWorker {
  readonly listeners = new Map<string, Array<(...args: unknown[]) => void>>()
  terminationCalls = 0
  terminateImpl: () => Promise<unknown> = async () => 0

  postMessage(message: unknown): void {
    void message
  }

  on(event: string, listener: (...args: unknown[]) => void): unknown {
    const listeners = this.listeners.get(event) ?? []
    listeners.push(listener)
    this.listeners.set(event, listeners)
    return this
  }

  emit(event: string, ...args: unknown[]): void {
    for (const listener of this.listeners.get(event) ?? []) listener(...args)
  }

  terminate(): Promise<unknown> {
    this.terminationCalls++
    return this.terminateImpl()
  }
}

class ControlledTransportImpl implements ControlledTransport {
  private readonly readyState = deferred<undefined>()
  private readonly callbacks: DbWorkerTransportCallbacks
  private responder: Responder | undefined
  private closeCount = 0
  private readySettled = false
  private closed = false
  private readonly inflight = new Set<ReturnType<typeof deferred<unknown>>>()
  readonly calls: ControlledCall[] = []

  readonly ready = this.readyState.promise

  constructor(callbacks: DbWorkerTransportCallbacks, responder?: Responder) {
    this.callbacks = callbacks
    this.responder = responder
  }

  get closeCalls(): number {
    return this.closeCount
  }

  readonly request = (request: DbWorkerCall): Effect.Effect<unknown, unknown> =>
    Effect.tryPromise({ try: () => this.send(request), catch: cause => cause })

  /** Open once the boot handshake resolves; the scope closes the transport. */
  readonly open: Effect.Effect<DbWorkerTransport, Error, Scope.Scope> = Effect.addFinalizer(() =>
    Effect.promise(() => this.close()),
  ).pipe(
    Effect.andThen(
      Effect.tryPromise({
        try: () => this.ready,
        catch: cause => (cause instanceof Error ? cause : new Error(String(cause))),
      }),
    ),
    Effect.as(this),
  )

  private send(request: DbWorkerCall): Promise<unknown> {
    return this.ready.then(() => {
      if (this.closed) throw new Error('worker transport closed')
      const pending = deferred<unknown>()
      this.inflight.add(pending)
      const finish = (settle: () => void): void => {
        if (!this.inflight.delete(pending)) return
        settle()
      }
      const call: ControlledCall = {
        tag: request.tag,
        payload: request.payload,
        resolve: value => finish(() => pending.resolve(value)),
        reject: error => finish(() => pending.reject(error)),
      }
      const index = this.calls.push(call) - 1
      this.responder?.(this, call, index)
      return pending.promise
    })
  }

  private close(): Promise<void> {
    this.closeCount++
    this.closed = true
    if (!this.readySettled) {
      this.readySettled = true
      this.readyState.reject(new Error('worker transport closed'))
    }
    return Promise.resolve()
  }

  resolveReady(): void {
    this.readySettled = true
    this.readyState.resolve(undefined)
  }

  rejectReady(error: Error): void {
    this.readySettled = true
    this.readyState.reject(error)
  }

  emitEvent(event: Parameters<DbWorkerTransportCallbacks['onEvent']>[0]): void {
    this.callbacks.onEvent(event)
  }

  fail(error: Error): void {
    this.callbacks.onFailure(error)
  }

  resolveCall(index: number, value: unknown): void {
    const call = this.calls[index]
    if (!call) throw new Error(`No transport call at index ${index}`)
    call.resolve(value)
  }

  rejectCall(index: number, error: Error): void {
    const call = this.calls[index]
    if (!call) throw new Error(`No transport call at index ${index}`)
    call.reject(error)
  }
}

export interface ControlledDbWorkerOptions {
  readonly respawnDelay?: (attempt: number) => Effect.Effect<Duration.Duration>
}

function controlledParts(
  responder?: Responder,
  onWorker?: (worker: ControlledWorker, transport: ControlledTransport) => void,
) {
  const workers: ControlledWorker[] = []
  const transports: ControlledTransport[] = []
  const init: DbWorkerData = { dbPath: ':memory:', dataDir: ':memory:', cacheDir: ':memory:' }
  const spawnWorker = (): ControlledWorker => {
    const worker = new ControlledWorkerPort()
    workers.push(worker)
    return worker
  }
  const makeTransport: DbWorkerTransportFactory = (_worker, callbacks) => {
    const transport = new ControlledTransportImpl(callbacks, responder)
    transports.push(transport)
    const worker = workers[workers.length - 1]
    if (worker) onWorker?.(worker, transport)
    return transport.open
  }
  return { workers, transports, init, spawnWorker, makeTransport }
}

/** A client that owns its lifetime until `shutdown`, on the live Clock. */
export function makeControlledDbWorker(
  responder?: Responder,
  onWorker?: (worker: ControlledWorker, transport: ControlledTransport) => void,
): ControlledDbWorker {
  const { workers, transports, init, spawnWorker, makeTransport } = controlledParts(responder, onWorker)
  const client = new DbWorkerClient(init, 'controlled-worker.js', spawnWorker, makeTransport)
  return { client, workers, transports }
}

/** A client owned by the current scope; its supervisor runs on the caller's Clock (TestClock under `it.effect`). */
export const makeScopedControlledDbWorker = (
  responder?: Responder,
  onWorker?: (worker: ControlledWorker, transport: ControlledTransport) => void,
  options: ControlledDbWorkerOptions = {},
): Effect.Effect<ControlledDbWorker, never, Scope.Scope> =>
  Effect.suspend(() => {
    const { workers, transports, init, spawnWorker, makeTransport } = controlledParts(responder, onWorker)
    return Effect.map(
      DbWorkerClient.make(init, 'controlled-worker.js', { spawnWorker, makeTransport, ...options }),
      client => ({ client, workers, transports }),
    )
  })
