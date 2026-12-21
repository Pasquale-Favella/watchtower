import {
  operationalLogLoggerLayerWithSink,
  type OperationalLogSink,
} from '@watchtower/infrastructure/logging/operational-log'
import { named, RpcInstrumentation } from '@watchtower/shared/rpc/instrumentation'
import { describe, expect, it } from '@watchtower/test-support/effect'
import * as Effect from 'effect/Effect'
import * as ErrorReporter from 'effect/ErrorReporter'
import * as Layer from 'effect/Layer'
import { Rpc, RpcGroup } from 'effect/rpc'
import * as RpcTest from 'effect/rpc/RpcTest'
import * as Schema from 'effect/Schema'

import {
  operationalLogErrorReporter,
  OperationalLogErrorReporterLayer,
  RPC_DEFECT_EVENT,
} from '@/platform/electron/main/rpc/error-reporter.js'
import { RPC_DEFECT_LOG_EVENT, RpcInstrumentationLive } from '@/platform/electron/main/rpc/rpc-instrumentation.js'

const secret = 'C:\\private\\secret stack'

class ExpectedError extends Schema.TaggedError<ExpectedError>()('ExpectedError', {}) {}
class IgnoredDefect extends Error {
  override readonly [ErrorReporter.ignore] = true
}

function recorder() {
  const records: Array<{ level: string; event: string; fields: Record<string, unknown> }> = []
  const layer = ErrorReporter.layer([
    operationalLogErrorReporter((level, event, fields) => records.push({ level, event, fields })),
  ])
  return { records, layer }
}

const report = <A, E>(effect: Effect.Effect<A, E>, layer: Layer.Layer<never>) =>
  Effect.exit(Effect.withErrorReporting(effect)).pipe(Effect.provide(layer))

const Group = RpcGroup.make(
  Rpc.make('dies', { success: Schema.Void, error: ExpectedError }),
  Rpc.make('fails', { success: Schema.Void, error: ExpectedError }),
)

describe('Operational log error reporter', () => {
  it.effect('reports a defect by code only', () =>
    Effect.gen(function* () {
      const { records, layer } = recorder()
      yield* report(Effect.die(new TypeError(secret)), layer)
      expect(records).toEqual([{ level: 'error', event: RPC_DEFECT_EVENT, fields: { code: 'type' } }])
    }),
  )

  it.effect('skips typed failures, interruptions and ignored defects', () =>
    Effect.gen(function* () {
      const { records, layer } = recorder()
      yield* report(Effect.fail(new ExpectedError()), layer)
      yield* report(Effect.interrupt, layer)
      yield* report(Effect.die(new IgnoredDefect(secret)), layer)
      expect(records).toEqual([])
    }),
  )

  it.effect('reports a handler defect that reaches the RPC server, but not its typed failures', () =>
    Effect.gen(function* () {
      const { records, layer } = recorder()
      const handlers = Group.toLayer({
        dies: () => Effect.die(new RangeError(secret)),
        fails: () => new ExpectedError(),
      })
      yield* Effect.gen(function* () {
        const client = yield* RpcTest.makeClient(Group)
        yield* Effect.exit(client.fails())
        yield* Effect.exit(client.dies())
      }).pipe(Effect.scoped, Effect.provide(handlers), Effect.provide(layer))
      expect(records).toEqual([{ level: 'error', event: RPC_DEFECT_EVENT, fields: { code: 'range' } }])
    }),
  )

  it.effect('files an instrumented handler defect once, as the middleware record that names the method', () =>
    Effect.gen(function* () {
      const records: Array<{ level: string; event: string; fields: Record<string, unknown> }> = []
      const push = (level: string, event: string, fields: Record<string, unknown>) =>
        records.push({ level, event, fields })
      const sink: OperationalLogSink = { emit: push }
      const reporter = ErrorReporter.layer([operationalLogErrorReporter(push)])
      const Instrumented = named('demo', RpcGroup.make(Rpc.make('objectDefect'), Rpc.make('stringDefect'))).middleware(
        RpcInstrumentation,
      )
      const handlers = Instrumented.toLayer({
        objectDefect: () => Effect.die(new RangeError(secret)),
        stringDefect: () => Effect.die(secret),
      })
      yield* Effect.gen(function* () {
        const client = yield* RpcTest.makeClient(Instrumented)
        yield* Effect.exit(client.objectDefect())
        yield* Effect.exit(client.stringDefect())
      }).pipe(
        Effect.scoped,
        Effect.provide(
          Layer.mergeAll(handlers, RpcInstrumentationLive, reporter, operationalLogLoggerLayerWithSink(sink, 'main')),
        ),
      )
      const defects = records.filter(
        record => record.event === RPC_DEFECT_EVENT || record.event === RPC_DEFECT_LOG_EVENT,
      )
      expect(defects.map(record => [record.event, record.fields['method']])).toEqual([
        [RPC_DEFECT_LOG_EVENT, 'objectDefect'],
        [RPC_DEFECT_LOG_EVENT, 'stringDefect'],
      ])
      expect(JSON.stringify(records)).not.toContain('secret')
    }),
  )

  it.effect('installs the live reporter as a runtime reference', () =>
    Effect.gen(function* () {
      const reporters = yield* Effect.service(ErrorReporter.CurrentErrorReporters).pipe(
        Effect.provide(OperationalLogErrorReporterLayer),
      )
      expect(reporters.size).toBe(1)
    }),
  )
})
