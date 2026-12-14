import * as Cause from 'effect/Cause'
import * as Context from 'effect/Context'
import * as Effect from 'effect/Effect'
import * as Layer from 'effect/Layer'
import * as Queue from 'effect/Queue'
import type * as Rpc from 'effect/rpc/Rpc'
import type * as RpcGroup from 'effect/rpc/RpcGroup'
import * as Schema from 'effect/Schema'
import * as Stream from 'effect/Stream'

import {
  SequencedWorkerEventSchema,
  WorkerConfigRpcs,
  WorkerCurrencyRpcs,
  WorkerEventSchema,
  WorkerLifecycleRpcs,
  WorkerQueryRpcs,
  WorkerRpcError,
  WorkerRpcGroup,
  type WorkerRpcSuccess,
  WorkerScanRpcs,
  WorkerSettingsRpcs,
} from '@/shared/rpc/worker.js'
import type { DbWorkerContext, DbWorkerEmit } from '@/platform/electron/workers/context.js'
import type { DbWorkerEvent } from '@/platform/electron/workers/protocol.js'
import { workerRpcError } from '@/platform/electron/workers/rpc-errors.js'
import type { DbWorkerCall, DbWorkerPayload, DbWorkerTag } from '@/platform/electron/workers/rpc-operations.js'

const decodeUnknownResultWorkerEvent = Schema.decodeUnknownResult(WorkerEventSchema)

const decodeUnknownResultSequencedWorkerEvent = Schema.decodeUnknownResult(SequencedWorkerEventSchema)

const EVENT_CAPACITY = 4096
const EVENT_BYTE_CAPACITY = 2 * 1024 * 1024
const SINGLE_EVENT_BYTE_CAPACITY = 1024 * 1024

type WorkerContext = Pick<DbWorkerContext, 'dispatchEffect' | 'close'>
type FatalHandler = (error: WorkerRpcError) => void

export interface DbWorkerRpcServerOptions {
  /** Construct the existing worker context/runtime and wire its broadcasts here. */
  readonly createContext: (emit: DbWorkerEmit) => Promise<WorkerContext>
  /** Notify the existing supervisor that this worker generation is no longer usable. */
  readonly onFatal: FatalHandler
}

type WorkerRpcDefinition = RpcGroup.Rpcs<typeof WorkerRpcGroup>
type WorkerUnaryTag = Exclude<WorkerRpcDefinition['_tag'], 'worker:events'>
type WorkerUnarySuccess<Tag extends WorkerUnaryTag> = Rpc.Success<Extract<WorkerRpcDefinition, { readonly _tag: Tag }>>

interface WorkerRpcServerStateService {
  readonly ready: () => Effect.Effect<WorkerRpcSuccess<true>, WorkerRpcError>
  readonly dispatch: <Tag extends DbWorkerTag>(
    tag: Tag,
    payload: DbWorkerPayload<Tag>,
    failureCode: 'query-failed' | 'command-failed',
  ) => Effect.Effect<WorkerUnarySuccess<Tag>, WorkerRpcError>
  readonly events: () => Stream.Stream<SequencedWorkerEvent, WorkerRpcError>
  readonly close: () => Effect.Effect<void>
}

type SequencedWorkerEvent = Schema.Schema.Type<typeof SequencedWorkerEventSchema>

class WorkerRpcServerState extends Context.Service<WorkerRpcServerState, WorkerRpcServerStateService>()(
  'watchtower/main/DbWorkerRpcServerState',
) {}

const workerError = (code: WorkerRpcError['code']): WorkerRpcError =>
  new WorkerRpcError({ code, message: 'The database worker operation failed.' })

const byteLength = (value: unknown): number => {
  try {
    return Buffer.byteLength(JSON.stringify(value) ?? '', 'utf8')
  } catch {
    return Number.POSITIVE_INFINITY
  }
}

class WorkerRpcServerStateImpl implements WorkerRpcServerStateService {
  private readonly queue: Queue.Queue<SequencedWorkerEvent, WorkerRpcError>
  private readonly options: DbWorkerRpcServerOptions
  private contextPromise: Promise<WorkerContext> | undefined
  private context: WorkerContext | undefined
  private contextClosePromise: Promise<void> | undefined
  private closePromise: Promise<void> | undefined
  private closing = false
  private failure: WorkerRpcError | undefined
  private eventSequence = 0
  private queuedEventCount = 0
  private queuedEventBytes = 0
  private activeConsumer = false

  constructor(queue: Queue.Queue<SequencedWorkerEvent, WorkerRpcError>, options: DbWorkerRpcServerOptions) {
    this.queue = queue
    this.options = options
  }

  readonly ready = (): Effect.Effect<WorkerRpcSuccess<true>, WorkerRpcError> =>
    Effect.tryPromise({
      try: async () => {
        await this.getContext()
        return { value: true as const, eventSequence: this.eventSequence }
      },
      catch: error => (error instanceof WorkerRpcError ? error : workerRpcError(error, 'initialization-failed')),
    })

  readonly dispatch = <Tag extends DbWorkerTag>(
    tag: Tag,
    payload: DbWorkerPayload<Tag>,
    failureCode: 'query-failed' | 'command-failed',
  ): Effect.Effect<WorkerUnarySuccess<Tag>, WorkerRpcError> =>
    Effect.tryPromise({
      try: () => this.getContext(),
      catch: error => (error instanceof WorkerRpcError ? error : this.operationError(error, failureCode)),
    }).pipe(
      Effect.flatMap(context =>
        // A tag and its payload come from the same generated handler signature.
        context.dispatchEffect({ tag, payload } as DbWorkerCall).pipe(
          Effect.map(value => {
            if (tag === 'worker:shutdown') this.contextClosePromise ??= Promise.resolve()
            return { value, eventSequence: this.eventSequence }
          }),
          Effect.catchCause(cause => Effect.fail(this.operationError(cause, failureCode))),
        ),
      ),
      Effect.flatMap(result => this.decodeSuccess(tag, result, failureCode)),
    )

  readonly events = (): Stream.Stream<SequencedWorkerEvent, WorkerRpcError> =>
    Stream.unwrap(
      Effect.suspend(() => {
        if (this.activeConsumer) return Effect.fail(workerError('conflict'))
        this.activeConsumer = true
        const readyEvent = decodeUnknownResultSequencedWorkerEvent({
          sequence: 0,
          event: { event: 'worker:events-ready' },
        })
        if (readyEvent._tag === 'Failure') {
          this.activeConsumer = false
          return Effect.fail(workerError('unavailable'))
        }
        const eventStream = Stream.fromQueue(this.queue).pipe(
          Stream.mapEffect(frame =>
            Effect.sync(() => {
              this.queuedEventCount = Math.max(0, this.queuedEventCount - 1)
              this.queuedEventBytes = Math.max(0, this.queuedEventBytes - byteLength(frame))
              return frame
            }),
          ),
        )
        return Effect.succeed(
          Stream.concat(Stream.make(readyEvent.success), eventStream).pipe(
            Stream.ensuring(Effect.sync(() => (this.activeConsumer = false))),
          ),
        )
      }),
    )

  readonly close = (): Effect.Effect<void> =>
    Effect.tryPromise({
      try: () => {
        this.closing = true
        this.closePromise ??= (async () => {
          let context = this.context
          if (!context && this.contextPromise) {
            try {
              context = await this.contextPromise
            } catch {
              return
            }
          }
          if (context) await this.closeContext(context)
        })()
        return this.closePromise
      },
      catch: () => undefined,
    }).pipe(Effect.catchCause(() => Effect.void))

  acceptEvent = (raw: DbWorkerEvent): void => {
    if (this.failure) return
    this.eventSequence += 1
    const decoded = (() => {
      try {
        return decodeUnknownResultWorkerEvent(raw)
      } catch {
        return null
      }
    })()
    if (decoded === null) {
      this.failGeneration(workerError('unavailable'))
      return
    }
    if (decoded._tag === 'Failure' || decoded.success.event === 'worker:events-ready') {
      this.failGeneration(workerError('unavailable'))
      return
    }
    const sequenced = { sequence: this.eventSequence, event: decoded.success }
    const bytes = byteLength(sequenced)
    if (
      bytes > SINGLE_EVENT_BYTE_CAPACITY ||
      this.queuedEventCount >= EVENT_CAPACITY ||
      this.queuedEventBytes + bytes > EVENT_BYTE_CAPACITY ||
      !Queue.offerUnsafe(this.queue, sequenced)
    ) {
      this.failGeneration(workerError('event-overflow'))
      return
    }
    this.queuedEventCount += 1
    this.queuedEventBytes += bytes
  }

  private getContext(): Promise<WorkerContext> {
    if (this.failure) return Promise.reject(this.failure)
    if (this.closing) return Promise.reject(workerError('shutting-down'))
    this.contextPromise ??= Promise.resolve()
      .then(() => this.options.createContext(this.acceptEvent))
      .then(async context => {
        this.context = context
        if (this.failure || this.closing) {
          await this.closeContext(context)
          throw this.failure ?? workerError('shutting-down')
        }
        return context
      })
      .catch(error => {
        const failure = error instanceof WorkerRpcError ? error : workerRpcError(error, 'initialization-failed')
        this.failGeneration(failure)
        throw failure
      })
    return this.contextPromise
  }

  private closeContext(context: WorkerContext): Promise<void> {
    this.contextClosePromise ??= Promise.resolve()
      .then(() => context.close())
      .catch(() => undefined)
    return this.contextClosePromise
  }

  private decodeSuccess<Tag extends WorkerUnaryTag>(
    tag: Tag,
    result: { readonly value: unknown; readonly eventSequence: number },
    failureCode: 'query-failed' | 'command-failed',
  ): Effect.Effect<WorkerUnarySuccess<Tag>, WorkerRpcError> {
    const rpc = WorkerRpcGroup.requests.get(tag)
    if (!rpc) return Effect.fail(workerError('unavailable'))
    const decoded = Schema.decodeUnknownResult(rpc.successSchema)(result)
    return decoded._tag === 'Failure'
      ? Effect.fail(this.operationError(workerError(failureCode), failureCode))
      : Effect.succeed(decoded.success as WorkerUnarySuccess<Tag>)
  }

  private operationError(error: unknown, fallbackCode: 'query-failed' | 'command-failed'): WorkerRpcError {
    const safe = workerRpcError(error, fallbackCode)
    return new WorkerRpcError({
      code: safe.code,
      message: safe.message,
      eventSequence: this.eventSequence,
    })
  }

  private failGeneration(error: WorkerRpcError): void {
    if (this.failure) return
    this.failure = error
    Queue.failCauseUnsafe(this.queue, Cause.fail(error))
    try {
      this.options.onFatal(error)
    } catch {
      // The failed generation is already visible through the RPC stream.
    }
  }
}

/** Build one typed RPC handler layer over the worker's existing context. */
export function dbWorkerRpcServerLayer(options: DbWorkerRpcServerOptions) {
  const stateLayer = Layer.effect(
    WorkerRpcServerState,
    Effect.gen(function* () {
      const queue = yield* Queue.bounded<SequencedWorkerEvent, WorkerRpcError>(EVENT_CAPACITY)
      const state = new WorkerRpcServerStateImpl(queue, options)
      yield* Effect.addFinalizer(state.close)
      return WorkerRpcServerState.of(state)
    }),
  )

  const query = <Tag extends DbWorkerTag>(tag: Tag, payload: DbWorkerPayload<Tag>) =>
    Effect.flatMap(WorkerRpcServerState, state => state.dispatch(tag, payload, 'query-failed'))
  const command = <Tag extends DbWorkerTag>(tag: Tag, payload: DbWorkerPayload<Tag>) =>
    Effect.flatMap(WorkerRpcServerState, state => state.dispatch(tag, payload, 'command-failed'))

  // One handler layer per service group; each `toLayer` record must name
  // every RPC of its group, and the merged layer serves WorkerRpcGroup.
  const lifecycle = WorkerLifecycleRpcs.toLayer({
    'worker:ready': () => Effect.flatMap(WorkerRpcServerState, state => state.ready()),
    'worker:shutdown': payload => command('worker:shutdown', payload),
    'worker:events': () => Stream.unwrap(Effect.map(WorkerRpcServerState, state => state.events())),
  })

  const queries = WorkerQueryRpcs.toLayer({
    'store:views': payload => query('store:views', payload),
    'store:projects': payload => query('store:projects', payload),
    'store:sessions': payload => query('store:sessions', payload),
    'store:session': payload => query('store:session', payload),
    'store:analytics': payload => query('store:analytics', payload),
    'overview:query': payload => query('overview:query', payload),
    'sessions:view': payload => query('sessions:view', payload),
    'pullRequests:view': payload => query('pullRequests:view', payload),
    'spend:view': payload => query('spend:view', payload),
    'models:view': payload => query('models:view', payload),
    'compare:view': payload => query('compare:view', payload),
    'optimize:view': payload => query('optimize:view', payload),
    'optimize:yield': payload => query('optimize:yield', payload),
    'skills:view': payload => query('skills:view', payload),
    'store:search': payload => query('store:search', payload),
    'export:csv': payload => command('export:csv', payload),
    'export:json': payload => command('export:json', payload),
    'ledger-mcp:scope': payload => query('ledger-mcp:scope', payload),
    'ledger-mcp:calls': payload => query('ledger-mcp:calls', payload),
  })

  const config = WorkerConfigRpcs.toLayer({
    'skills:dismiss': payload => command('skills:dismiss', payload),
    'models:addAlias': payload => command('models:addAlias', payload),
    'models:getAliases': payload => query('models:getAliases', payload),
    'models:removeAlias': payload => command('models:removeAlias', payload),
    'models:getPriceOverrides': payload => query('models:getPriceOverrides', payload),
    'models:removePriceOverride': payload => command('models:removePriceOverride', payload),
    'models:setPrice': payload => command('models:setPrice', payload),
    'ledger-mcp:startup:get': payload => query('ledger-mcp:startup:get', payload),
    'ledger-mcp:startup:set': payload => command('ledger-mcp:startup:set', payload),
    'cadence:get': payload => query('cadence:get', payload),
    'cadence:set': payload => command('cadence:set', payload),
  })

  const scan = WorkerScanRpcs.toLayer({
    'scan:start': payload => command('scan:start', payload),
    'scan:active': payload => query('scan:active', payload),
    'scan:abort': payload => command('scan:abort', payload),
    'store:status': payload => query('store:status', payload),
  })

  const settings = WorkerSettingsRpcs.toLayer({
    'settings:info': payload => query('settings:info', payload),
    'settings:clear': payload => command('settings:clear', payload),
    'pricing:refresh': payload => command('pricing:refresh', payload),
  })

  const currency = WorkerCurrencyRpcs.toLayer({
    'currency:get': payload => query('currency:get', payload),
    'currency:set': payload => command('currency:set', payload),
    'currency:list': payload => query('currency:list', payload),
  })

  const handlers = Layer.mergeAll(lifecycle, queries, config, scan, settings, currency)

  return handlers.pipe(Layer.provide(stateLayer))
}
