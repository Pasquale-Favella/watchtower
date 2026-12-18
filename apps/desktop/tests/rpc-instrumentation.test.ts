import { HarnessAuthService } from '@watchtower/infrastructure/agent-harnesses/harness-auth/service'
import {
  makeOperationalLogTracer,
  operationalLogLoggerLayerWithSink,
  OperationalLogMetricLayer,
  type OperationalLogSink,
  SPAN_EVENT,
} from '@watchtower/infrastructure/logging/operational-log'
import { ApplicationRpcGroup, BeaconRpcGroup, PanelRpcGroup } from '@watchtower/shared/rpc/application'
import { HarnessAuthRpcError, HarnessAuthRpcGroup } from '@watchtower/shared/rpc/harness-auth'
import { named, RpcGroupName, RpcInstrumentation } from '@watchtower/shared/rpc/instrumentation'
import { NativeRpcError, NativeRpcGroup } from '@watchtower/shared/rpc/native'
import { describe, expect, it } from '@watchtower/test-support/effect'
import * as Cause from 'effect/Cause'
import * as Context from 'effect/Context'
import * as Effect from 'effect/Effect'
import * as Exit from 'effect/Exit'
import * as Layer from 'effect/Layer'
import * as Metric from 'effect/Metric'
import * as Rpc from 'effect/rpc/Rpc'
import * as RpcGroup from 'effect/rpc/RpcGroup'
import * as RpcTest from 'effect/rpc/RpcTest'
import * as Schema from 'effect/Schema'
import * as Tracer from 'effect/Tracer'

import { harnessAuthHandlers } from '../src/platform/electron/main/rpc/harness-auth-handlers.js'
import { nativeHandlers, type NativeRpcCapabilities } from '../src/platform/electron/main/rpc/native-handlers.js'
import {
  RPC_DEFECT_LOG_EVENT,
  RPC_DURATION_METRIC,
  RPC_REQUESTS_METRIC,
  RpcInstrumentationLive,
} from '../src/platform/electron/main/rpc/rpc-instrumentation.js'
import { DbWorkerRequestError } from '../src/platform/electron/workers/db-worker.js'

interface Captured {
  readonly level: string
  readonly event: string
  readonly fields: Record<string, unknown>
}

function capture() {
  const records: Captured[] = []
  const sink: OperationalLogSink = { emit: (level, event, fields) => records.push({ level, event, fields }) }
  const observability = Layer.mergeAll(
    operationalLogLoggerLayerWithSink(sink, 'main'),
    Layer.succeed(Tracer.Tracer, makeOperationalLogTracer('main', sink)),
    OperationalLogMetricLayer,
  )
  return { records, observability }
}

class DemoError extends Schema.TaggedError<DemoError>()('DemoError', { code: Schema.Literal('nope') }) {}

const DemoGroup = named(
  'demo',
  RpcGroup.make(
    Rpc.make('demo:ok', { success: Schema.Number }),
    Rpc.make('demo:fail', { error: DemoError }),
    Rpc.make('demo:boom'),
  ),
).middleware(RpcInstrumentation)

const demoHandlers = DemoGroup.toLayer({
  'demo:ok': () => Effect.succeed(1),
  'demo:fail': () => Effect.fail(new DemoError({ code: 'nope' })),
  'demo:boom': () => Effect.die(new TypeError('C:\\private\\secret')),
})

const counterFor = (snapshots: ReadonlyArray<Metric.Metric.Snapshot>, method: string, outcome: string) =>
  snapshots.find(
    snapshot =>
      snapshot.id === RPC_REQUESTS_METRIC &&
      snapshot.attributes?.['rpc.method'] === method &&
      snapshot.attributes['outcome'] === outcome,
  )

describe('RpcInstrumentation', () => {
  it.effect('opens a server span per method named by group and method', () => {
    const { records, observability } = capture()
    return Effect.gen(function* () {
      const client = yield* RpcTest.makeClient(DemoGroup)
      expect(yield* client['demo:ok']()).toBe(1)
      const spans = records.filter(record => record.event === SPAN_EVENT && record.fields['op'] === 'rpc.demo.demo:ok')
      expect(spans).toHaveLength(1)
      expect(spans[0]).toMatchObject({ level: 'debug', fields: { kind: 'server' } })
    }).pipe(Effect.scoped, Effect.provide(Layer.mergeAll(demoHandlers, RpcInstrumentationLive, observability)))
  })

  it.effect('counts each outcome and records latency in the metric registry', () => {
    const { observability } = capture()
    return Effect.gen(function* () {
      const client = yield* RpcTest.makeClient(DemoGroup)
      yield* client['demo:ok']()
      yield* Effect.exit(client['demo:fail']())
      yield* Effect.exit(client['demo:boom']())
      const snapshots = yield* Metric.snapshot
      expect(counterFor(snapshots, 'demo:ok', 'success')?.state).toMatchObject({ count: 1 })
      expect(counterFor(snapshots, 'demo:fail', 'failure')?.state).toMatchObject({ count: 1 })
      expect(counterFor(snapshots, 'demo:boom', 'defect')?.state).toMatchObject({ count: 1 })
      const latency = snapshots.filter(snapshot => snapshot.id === RPC_DURATION_METRIC)
      expect(latency.map(snapshot => snapshot.attributes?.['rpc.group'])).toEqual(['demo', 'demo', 'demo'])
    }).pipe(Effect.scoped, Effect.provide(Layer.mergeAll(demoHandlers, RpcInstrumentationLive, observability)))
  })

  it.effect('logs a defect with its code but never an expected failure', () => {
    const { records, observability } = capture()
    return Effect.gen(function* () {
      const client = yield* RpcTest.makeClient(DemoGroup)
      yield* Effect.exit(client['demo:fail']())
      yield* Effect.exit(client['demo:boom']())
      const defects = records.filter(record => record.event === RPC_DEFECT_LOG_EVENT)
      expect(defects).toHaveLength(1)
      expect(defects[0]).toMatchObject({
        level: 'error',
        fields: { op: 'rpc.demo.demo:boom', method: 'demo:boom', kind: 'defect', code: 'type' },
      })
      expect(JSON.stringify(records)).not.toContain('secret')
    }).pipe(Effect.scoped, Effect.provide(Layer.mergeAll(demoHandlers, RpcInstrumentationLive, observability)))
  })

  it('is declared on every method each renderer role serves, with a group name', () => {
    interface RpcView {
      readonly _tag: string
      readonly middlewares: ReadonlySet<{ readonly key: string }>
      readonly annotations: Context.Context<never>
    }
    const groups: ReadonlyArray<{ readonly requests: ReadonlyMap<string, RpcView> }> = [
      ApplicationRpcGroup,
      PanelRpcGroup,
      BeaconRpcGroup,
    ]
    for (const group of groups) {
      for (const rpc of group.requests.values()) {
        expect(
          [...rpc.middlewares].map(middleware => middleware.key),
          rpc._tag,
        ).toContain(RpcInstrumentation.key)
        expect(Context.get(rpc.annotations, RpcGroupName), rpc._tag).not.toBe('unnamed')
      }
    }
    const exportRpc = ApplicationRpcGroup.requests.get('export')
    expect(exportRpc && Context.get(exportRpc.annotations, RpcGroupName)).toBe('native')
  })
})

/** The typed failure an exit carries, or undefined for a success, defect or interruption. */
const failureOf = (exit: Exit.Exit<unknown, unknown>) => {
  if (exit._tag === 'Success') return undefined
  const found = Cause.findError(exit.cause)
  return found._tag === 'Success' ? found.success : undefined
}

const boundaryRecords = (records: readonly Captured[]) => records.filter(record => record.event === 'rpc.boundary')

const nativeCapabilities = (getAppVersion: NativeRpcCapabilities['getAppVersion']): NativeRpcCapabilities =>
  ({ getAppVersion }) as unknown as NativeRpcCapabilities

describe('native handlers on the RPC boundary', () => {
  const operationFailed = new NativeRpcError({ code: 'operation-failed', message: 'Native operation failed' })

  it.effect('maps a worker failure to the wire error without logging it', () => {
    const { records, observability } = capture()
    return Effect.gen(function* () {
      const client = yield* RpcTest.makeClient(NativeRpcGroup)
      expect(failureOf(yield* Effect.exit(client['app:version']()))).toStrictEqual(operationFailed)
      expect(boundaryRecords(records)).toEqual([])
    }).pipe(
      Effect.scoped,
      Effect.provide(
        Layer.merge(
          nativeHandlers(
            nativeCapabilities(() => Effect.fail(DbWorkerRequestError.fromCause('scan:active', new Error('x')))),
          ),
          observability,
        ),
      ),
    )
  })

  it.effect('logs an unexpected failure and a defect, then crosses as the wire error', () => {
    const { records, observability } = capture()
    let calls = 0
    return Effect.gen(function* () {
      const client = yield* RpcTest.makeClient(NativeRpcGroup)
      expect(failureOf(yield* Effect.exit(client['app:version']()))).toStrictEqual(operationFailed)
      expect(failureOf(yield* Effect.exit(client['app:version']()))).toStrictEqual(operationFailed)
      expect(boundaryRecords(records).map(record => record.fields['kind'])).toEqual(['unexpected-failure', 'defect'])
      expect(boundaryRecords(records).every(record => record.fields['op'] === 'rpc.native')).toBe(true)
    }).pipe(
      Effect.scoped,
      Effect.provide(
        Layer.merge(
          nativeHandlers(
            nativeCapabilities(() =>
              calls++ === 0 ? Effect.fail(new Error('dialog failed')) : Effect.die(new TypeError('bug')),
            ),
          ),
          observability,
        ),
      ),
    )
  })
})

describe('harness auth handlers on the RPC boundary', () => {
  const service = (state: HarnessAuthService['Service']['state']) => Layer.mock(HarnessAuthService)({ state })

  it.effect('passes the wire error through unlogged and turns a defect into a logged unavailable', () => {
    const { records, observability } = capture()
    let calls = 0
    const busy = new HarnessAuthRpcError({ code: 'busy', message: 'busy' })
    return Effect.gen(function* () {
      const client = yield* RpcTest.makeClient(HarnessAuthRpcGroup)
      expect(failureOf(yield* Effect.exit(client['harnessAuth:state']({ instanceId: 'a' })))).toStrictEqual(busy)
      expect(boundaryRecords(records)).toEqual([])
      const defect = yield* Effect.exit(client['harnessAuth:state']({ instanceId: 'a' }))
      expect(defect).toMatchObject({ _tag: 'Failure' })
      expect(boundaryRecords(records)).toMatchObject([{ fields: { op: 'rpc.harness-auth', kind: 'defect' } }])
    }).pipe(
      Effect.scoped,
      Effect.provide(
        Layer.merge(
          harnessAuthHandlers().pipe(
            Layer.provide(service(() => (calls++ === 0 ? Effect.fail(busy) : Effect.die(new TypeError('bug'))))),
          ),
          observability,
        ),
      ),
    )
  })
})
