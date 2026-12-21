import type { AppLifecycleFrame, LifecycleEvent } from '@watchtower/shared/rpc/lifecycle'
import { RendererConnection } from '@watchtower/shared/rpc/reconnecting-protocol'
import * as Data from 'effect/Data'
import * as Effect from 'effect/Effect'
import * as Layer from 'effect/Layer'
import * as Option from 'effect/Option'
import * as Atom from 'effect/reactivity/Atom'
import * as AtomRegistry from 'effect/reactivity/AtomRegistry'
import * as Reactivity from 'effect/reactivity/Reactivity'
import * as Stream from 'effect/Stream'

import {
  appliedLedgerGenerationAtom,
  configInvalidationRevisionAtom,
} from '@/renderer/platform/atoms/config-change-atoms.js'
import {
  applyStoreMetadataAtom,
  rehydrateScanAtom,
  resetScanMetadataAtom,
  scanErrorAtom,
  scanIdleAtom,
  scanProgressAtom,
} from '@/renderer/platform/atoms/scan-atoms.js'
import { activeCurrencyAtom, currencyChangedAtom } from '@/renderer/platform/atoms/settings-atoms'
import { ApplicationClient, ApplicationProtocolLayer } from '@/renderer/platform/lib/application-rpc'
import { runtime as sharedRuntime } from '@/renderer/platform/renderer-runtime.js'

export type AppLifecycleReadiness = {
  readonly state: 'inactive' | 'pending' | 'ready' | 'failed'
  readonly message: string | null
}

export const appLifecycleReadinessAtom = Atom.keepAlive(
  Atom.make<AppLifecycleReadiness>({ state: 'inactive', message: null }),
)

const UNAVAILABLE_MESSAGE = 'Application connection unavailable. Reconnecting.'
const FIRST_RETRY_DELAY_MS = 100
const MAX_RETRY_DELAY_MS = 3_000
export const APP_LIFECYCLE_CATEGORIES = [
  'scan',
  'store',
  'reset',
  'config',
  'currency',
  'updates',
  'harnesses',
] as const

export interface LifecycleCursor {
  epoch: string | undefined
  generation: number | undefined
  sequence: number
}

export type AppLifecycleSnapshotState = Extract<AppLifecycleFrame, { _tag: 'Snapshot' }>['state']

/**
 * Feature-owned reactions to the app lifecycle stream. The platform applies scan, store, config and currency events
 * itself; features export a handler for the rest and the window composition root registers it, so this module never
 * imports a feature.
 */
export interface AppLifecycleHandler {
  /** Applies one lifecycle event to feature atoms. Handlers run in registration order. */
  readonly onEvent?: (registry: AtomRegistry.AtomRegistry, event: LifecycleEvent) => void
  /** Applies the authoritative state a versions snapshot carries. */
  readonly onSnapshot?: (registry: AtomRegistry.AtomRegistry, state: AppLifecycleSnapshotState) => void
  /** Re-reads feature state over RPC after each snapshot. */
  readonly resync?: (
    registry: AtomRegistry.AtomRegistry,
  ) => Effect.Effect<void, never, InstanceType<typeof ApplicationClient>>
  /** Restarts feature ledger queries after a successful ledger clear. */
  readonly resetLedger?: (registry: AtomRegistry.AtomRegistry) => void
}

const lifecycleHandlers = new Set<AppLifecycleHandler>()

/** Registers a feature lifecycle handler; the returned function unregisters it. Registering twice is a no-op. */
export function registerAppLifecycleHandler(handler: AppLifecycleHandler): () => void {
  lifecycleHandlers.add(handler)
  return () => {
    lifecycleHandlers.delete(handler)
  }
}

const resetRegisteredLedgerQueries = (registry: AtomRegistry.AtomRegistry): void => {
  for (const handler of lifecycleHandlers) handler.resetLedger?.(registry)
}

export class LifecycleResnapshot extends Data.TaggedError('LifecycleResnapshot')<object> {}

export function dispatchAppLifecycleEvent<R = never>(
  registry: AtomRegistry.AtomRegistry,
  event: LifecycleEvent,
  applyStoreChanged: (
    metadata: Extract<LifecycleEvent, { _tag: 'StoreChanged' }>['metadata'],
  ) => Effect.Effect<void, never, R>,
): Effect.Effect<void, never, R> {
  for (const handler of lifecycleHandlers) handler.onEvent?.(registry, event)
  switch (event._tag) {
    case 'ScanProgress':
      registry.set(scanProgressAtom, event.progress)
      return Effect.void
    case 'ScanError':
      registry.set(scanErrorAtom, event.message)
      return Effect.void
    case 'ScanIdle':
      registry.set(scanIdleAtom, undefined)
      return Effect.void
    case 'StoreChanged':
      return applyStoreChanged(event.metadata)
    case 'ConfigChanged':
      return Effect.void
    case 'CurrencyChanged':
      registry.set(currencyChangedAtom, event.currency)
      return Effect.void
    case 'UpdateChanged':
    case 'HarnessesChanged':
    case 'HarnessSettingsChanged':
    case 'HarnessMaintenanceChanged':
    case 'HarnessInstallChanged':
    case 'HarnessAuthChanged':
      // Feature-owned: applied by the registered lifecycle handlers above.
      return Effect.void
    case 'LedgerReset':
      registry.set(rehydrateScanAtom, undefined)
      return Effect.void
  }
}

export interface LifecycleFrameCallbacks<R = never> {
  readonly registry: AtomRegistry.AtomRegistry
  readonly readinessAtom: Atom.Writable<AppLifecycleReadiness, AppLifecycleReadiness>
  readonly invalidate: () => Effect.Effect<void, never, Reactivity.Reactivity>
  readonly resetLedger: (registry: AtomRegistry.AtomRegistry) => void
  readonly onSnapshot?: () => Effect.Effect<void, never, R>
  readonly onEvent?: (event: LifecycleEvent) => Effect.Effect<void, never, R>
}

const setReadiness = (
  registry: AtomRegistry.AtomRegistry,
  atom: Atom.Writable<AppLifecycleReadiness, AppLifecycleReadiness>,
  state: AppLifecycleReadiness['state'],
): void => {
  const previous = registry.get(atom)
  let message: string | null = null
  if (state === 'failed') message = UNAVAILABLE_MESSAGE
  else if (state === 'pending') message = previous.message
  registry.set(atom, { state, message })
}

/** Applies one app lifecycle frame; callers reuse the cursor across reconnects. */
export function applyLifecycleFrame<R = never>(
  cursor: LifecycleCursor,
  callbacks: LifecycleFrameCallbacks<R>,
  frame: AppLifecycleFrame,
): Effect.Effect<void, LifecycleResnapshot, Reactivity.Reactivity | R> {
  const { registry, readinessAtom, invalidate, resetLedger } = callbacks

  if (frame._tag === 'Snapshot') {
    const state = frame.state
    if (cursor.epoch === state.epoch && state.sequence < cursor.sequence) return Effect.void
    const epochChanged = cursor.epoch !== undefined && cursor.epoch !== state.epoch
    const generationChanged = cursor.generation !== undefined && cursor.generation !== state.ledgerGeneration
    if (epochChanged || generationChanged) {
      registry.set(resetScanMetadataAtom, undefined)
      resetLedger(registry)
    }

    return invalidate().pipe(
      Effect.andThen(callbacks.onSnapshot?.() ?? Effect.void),
      Effect.tap(() =>
        Effect.sync(() => {
          const isCurrentEpoch = cursor.epoch === undefined || cursor.epoch === state.epoch
          if (!isCurrentEpoch || state.sequence >= cursor.sequence) {
            cursor.epoch = state.epoch
            cursor.generation = state.ledgerGeneration
            cursor.sequence = state.sequence
            registry.set(configInvalidationRevisionAtom, state.configRevision)
            registry.set(appliedLedgerGenerationAtom, state.ledgerGeneration)
            for (const handler of lifecycleHandlers) handler.onSnapshot?.(registry, state)
          }
          setReadiness(registry, readinessAtom, 'ready')
        }),
      ),
    )
  }

  if (cursor.epoch === undefined || frame.envelope.epoch !== cursor.epoch) {
    setReadiness(registry, readinessAtom, 'pending')
    return Effect.fail(new LifecycleResnapshot())
  }
  if (frame.envelope.sequence <= cursor.sequence) return Effect.void

  const event: LifecycleEvent = frame.envelope.event
  cursor.sequence = frame.envelope.sequence
  if (event._tag === 'LedgerReset') {
    resetLedger(registry)
    cursor.generation = event.ledgerGeneration
    return invalidate().pipe(
      Effect.andThen(callbacks.onEvent?.(event) ?? Effect.void),
      Effect.tap(() => Effect.sync(() => registry.set(appliedLedgerGenerationAtom, event.ledgerGeneration))),
    )
  }
  const invalidates = event._tag === 'ConfigChanged' || event._tag === 'StoreChanged'
  const afterInvalidation = invalidates ? invalidate() : Effect.void
  return afterInvalidation.pipe(
    Effect.andThen(callbacks.onEvent?.(event) ?? Effect.void),
    Effect.tap(() =>
      event._tag === 'ConfigChanged'
        ? Effect.sync(() => registry.set(configInvalidationRevisionAtom, event.configRevision))
        : Effect.void,
    ),
  )
}

export interface RpcLifecycleOptions {
  readonly runtime?: Atom.RegistryRuntimeFactory
  /** Injectable event source and connection layer for lifecycle tests. */
  readonly layer?: Layer.Layer<RendererConnection>
  readonly events?: () => Stream.Stream<AppLifecycleFrame, unknown>
  readonly readinessAtom?: Atom.Writable<AppLifecycleReadiness, AppLifecycleReadiness>
  readonly invalidate?: () => Effect.Effect<void, never, Reactivity.Reactivity>
  readonly resetLedger?: (registry: AtomRegistry.AtomRegistry) => void
  readonly onSnapshot?: () => Effect.Effect<void, never, InstanceType<typeof ApplicationClient>>
  readonly onEvent?: (event: LifecycleEvent) => Effect.Effect<void, never, InstanceType<typeof ApplicationClient>>
}

/** Creates one root-scoped application-event subscriber over the stable RPC client. */
export function createRpcLifecycleAtom(options: RpcLifecycleOptions = {}) {
  const runtime = options.runtime ?? sharedRuntime
  const layer = (get: Atom.AtomContext) => Layer.merge(get(ApplicationClient.runtime.layer), ApplicationProtocolLayer)
  const readinessAtom = options.readinessAtom ?? appLifecycleReadinessAtom
  const invalidate = options.invalidate ?? (() => Reactivity.invalidate(['ledger', 'pricing']))
  const resetLedger = options.resetLedger ?? resetRegisteredLedgerQueries
  const makeLoop = Effect.fnUntraced(function* (
    get: Atom.AtomContext,
    events: () => Stream.Stream<AppLifecycleFrame, unknown>,
  ) {
    const registry = get.registry
    const cursor: LifecycleCursor = { epoch: undefined, generation: undefined, sequence: -1 }
    setReadiness(registry, readinessAtom, 'pending')

    const waitForConnection = Effect.gen(function* () {
      const connection = yield* RendererConnection
      let state = yield* connection.current
      while (state._tag !== 'Connected') {
        setReadiness(registry, readinessAtom, state._tag === 'Failed' ? 'failed' : 'pending')
        const next = yield* Stream.runHead(
          connection.changes.pipe(
            Stream.tap(next =>
              Effect.sync(() => setReadiness(registry, readinessAtom, next._tag === 'Failed' ? 'failed' : 'pending')),
            ),
            Stream.filter(next => next._tag === 'Connected'),
          ),
        )
        if (Option.isSome(next)) state = next.value
        else yield* Effect.sleep(FIRST_RETRY_DELAY_MS)
      }
      return connection
    })

    let retryCount = 0
    let initialSnapshotReceived = false

    while (true) {
      const connection = yield* waitForConnection
      setReadiness(registry, readinessAtom, 'pending')
      let resnapshot = false
      const callbacks: LifecycleFrameCallbacks<InstanceType<typeof ApplicationClient>> = {
        registry,
        readinessAtom,
        invalidate,
        resetLedger,
        onSnapshot:
          options.onSnapshot ??
          (() => {
            const refreshScanMetadata = initialSnapshotReceived
            initialSnapshotReceived = true
            return Effect.gen(function* () {
              yield* Effect.forkScoped(
                Effect.gen(function* () {
                  if (refreshScanMetadata) yield* get.setResult(rehydrateScanAtom, undefined).pipe(Effect.ignore)
                  const currencyAtStart = registry.get(activeCurrencyAtom)
                  const client = yield* ApplicationClient
                  const currency = yield* Effect.result(client('currency:get', undefined))
                  if (currency._tag === 'Success' && registry.get(activeCurrencyAtom) === currencyAtStart)
                    registry.set(currencyChangedAtom, currency.success)
                  for (const handler of lifecycleHandlers) if (handler.resync) yield* handler.resync(registry)
                }),
              )
            })
          }),
        onEvent:
          options.onEvent ??
          (event =>
            dispatchAppLifecycleEvent(registry, event, metadata =>
              Effect.sync(() => registry.set(applyStoreMetadataAtom, metadata)),
            )),
      }
      yield* Effect.exit(
        Effect.scoped(
          Stream.runDrain(
            events().pipe(
              Stream.mapEffect(frame =>
                applyLifecycleFrame(cursor, callbacks, frame).pipe(
                  Effect.as(true),
                  Effect.catchTag('LifecycleResnapshot', () =>
                    Effect.sync(() => {
                      resnapshot = true
                      return false
                    }),
                  ),
                ),
              ),
              Stream.takeWhile(shouldContinue => shouldContinue),
            ),
          ),
        ),
      )

      if (resnapshot) {
        retryCount = 0
        continue
      }
      setReadiness(registry, readinessAtom, 'failed')

      const delay = Math.min(MAX_RETRY_DELAY_MS, FIRST_RETRY_DELAY_MS * 2 ** Math.min(retryCount, 5))
      retryCount += 1
      yield* Effect.sleep(delay)
      // Re-read connection state after the bounded delay; if disconnected, wait for its next Connected state.
      const state = yield* connection.current
      if (state._tag !== 'Connected') setReadiness(registry, readinessAtom, 'pending')
    }
  })

  const events = options.events
  const atom = events
    ? runtime(options.layer ?? ApplicationProtocolLayer).atom<never, never>(get => makeLoop(get, events))
    : runtime(layer).atom<never, never>(get =>
        Effect.gen(function* () {
          const client = yield* ApplicationClient
          return yield* makeLoop(get, () =>
            client('app:events', {
              categories: APP_LIFECYCLE_CATEGORIES,
              snapshot: 'versions',
            }),
          )
        }),
      )

  return { atom, readinessAtom }
}

const defaultLifecycle = createRpcLifecycleAtom()
export const appRpcLifecycleAtom = defaultLifecycle.atom
