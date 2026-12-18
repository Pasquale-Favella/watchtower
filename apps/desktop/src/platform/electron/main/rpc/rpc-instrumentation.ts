import { RpcGroupName, RpcInstrumentation } from '@watchtower/shared/rpc/instrumentation'
import * as Cause from 'effect/Cause'
import * as Clock from 'effect/Clock'
import * as Context from 'effect/Context'
import * as Duration from 'effect/Duration'
import * as Effect from 'effect/Effect'
import type * as Exit from 'effect/Exit'
import * as Layer from 'effect/Layer'
import * as Metric from 'effect/Metric'

import { markDefectRecorded } from '@/platform/electron/main/rpc/error-reporter.js'

/** Requests served, by `rpc.group`, `rpc.method` and `outcome`. */
export const RPC_REQUESTS_METRIC = 'rpc.requests' as const
/** Request latency in milliseconds, by `rpc.group` and `rpc.method`. A stream's latency is its whole lifetime. */
export const RPC_DURATION_METRIC = 'rpc.duration' as const
export const RPC_DEFECT_LOG_EVENT = 'rpc.request.defect' as const

export type RpcOutcome = 'success' | 'failure' | 'defect' | 'interrupted'

const requests = Metric.counter(RPC_REQUESTS_METRIC, { description: 'RPC requests served', incremental: true })
const duration = Metric.timer(RPC_DURATION_METRIC, { description: 'RPC request latency' })

/** Typed failures are the wire contract and cross as `failure`; a defect means a handler escaped its boundary. */
export function rpcOutcome(exit: Exit.Exit<unknown, unknown>): RpcOutcome {
  if (exit._tag === 'Success') return 'success'
  if (Cause.hasInterruptsOnly(exit.cause)) return 'interrupted'
  return Cause.hasDies(exit.cause) ? 'defect' : 'failure'
}

/**
 * The server half of {@link RpcInstrumentation}. Each request runs in a `rpc.<group>.<method>` server span (the
 * Operational tracer files its end at `debug`, which packaged builds drop), updates the request counter and latency
 * timer in the runtime's metric registry, and logs a defect with its cause, which the Operational log reduces to a
 * code. Expected failures are not logged here: the handler's `rpcBoundary` already decided what they mean. The
 * defect is marked as recorded, so the runtime's error reporter does not file it again as `rpc.defect`.
 */
export const rpcInstrumentation = RpcInstrumentation.of((effect, { rpc }) => {
  const group = Context.get(rpc.annotations, RpcGroupName)
  const method = rpc._tag
  const attributes = { 'rpc.group': group, 'rpc.method': method }
  const op = `rpc.${group}.${method}`
  const measured = Effect.flatMap(Clock.currentTimeNanos, start =>
    Effect.onExit(effect, exit =>
      Effect.gen(function* () {
        const outcome = rpcOutcome(exit)
        const elapsed = Duration.nanos((yield* Clock.currentTimeNanos) - start)
        yield* Metric.update(Metric.withAttributes(requests, { ...attributes, outcome }), 1)
        yield* Metric.update(Metric.withAttributes(duration, attributes), elapsed)
        if (outcome === 'defect' && exit._tag === 'Failure') {
          yield* Effect.logError(`${op} defect`, exit.cause).pipe(
            Effect.annotateLogs({ event: RPC_DEFECT_LOG_EVENT, op, method, kind: 'defect' }),
          )
          // This record names the method; the server's error reporter must not file the same defect again.
          yield* Effect.withFiber(fiber => Effect.sync(() => markDefectRecorded(exit.cause, fiber)))
        }
      }),
    ),
  )
  return Effect.withSpan(measured, op, { kind: 'server', attributes, captureStackTrace: false })
})

export const RpcInstrumentationLive: Layer.Layer<RpcInstrumentation> = Layer.succeed(
  RpcInstrumentation,
  rpcInstrumentation,
)
