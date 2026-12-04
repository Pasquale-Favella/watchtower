import * as Effect from 'effect/Effect'
import * as ErrorReporter from 'effect/ErrorReporter'
import * as Layer from 'effect/Layer'
import * as ManagedRuntime from 'effect/ManagedRuntime'
import { Rpc, RpcGroup } from 'effect/rpc'
import * as RpcTest from 'effect/rpc/RpcTest'
import * as Schema from 'effect/Schema'
import { describe, expect, it } from 'vitest'

import {
  operationalLogErrorReporter,
  OperationalLogErrorReporterLayer,
  RPC_DEFECT_EVENT,
} from '@/platform/electron/main/rpc/error-reporter.js'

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
  Effect.runPromise(Effect.exit(Effect.withErrorReporting(effect)).pipe(Effect.provide(layer)))

const Group = RpcGroup.make(
  Rpc.make('dies', { success: Schema.Void, error: ExpectedError }),
  Rpc.make('fails', { success: Schema.Void, error: ExpectedError }),
)

describe('Operational log error reporter', () => {
  it('reports a defect by code only', async () => {
    const { records, layer } = recorder()
    await report(Effect.die(new TypeError(secret)), layer)
    expect(records).toEqual([{ level: 'error', event: RPC_DEFECT_EVENT, fields: { code: 'type' } }])
  })

  it('skips typed failures, interruptions and ignored defects', async () => {
    const { records, layer } = recorder()
    await report(Effect.fail(new ExpectedError()), layer)
    await report(Effect.interrupt, layer)
    await report(Effect.die(new IgnoredDefect(secret)), layer)
    expect(records).toEqual([])
  })

  it('reports a handler defect that reaches the RPC server, but not its typed failures', async () => {
    const { records, layer } = recorder()
    const handlers = Group.toLayer({ dies: () => Effect.die(new RangeError(secret)), fails: () => new ExpectedError() })
    await Effect.runPromise(
      Effect.gen(function* () {
        const client = yield* RpcTest.makeClient(Group)
        yield* Effect.exit(client.fails())
        yield* Effect.exit(client.dies())
      }).pipe(Effect.scoped, Effect.provide(handlers), Effect.provide(layer)),
    )
    expect(records).toEqual([{ level: 'error', event: RPC_DEFECT_EVENT, fields: { code: 'range' } }])
  })

  it('installs the live reporter as a runtime reference', async () => {
    const runtime = ManagedRuntime.make(OperationalLogErrorReporterLayer)
    try {
      const reporters = await runtime.runPromise(Effect.service(ErrorReporter.CurrentErrorReporters))
      expect(reporters.size).toBe(1)
    } finally {
      await runtime.dispose()
    }
  })
})
