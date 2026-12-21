import { safeLogOperationalEvent } from '@watchtower/infrastructure/logging/operational-log'
import { errorCodeFor, type LogLevel } from '@watchtower/shared/logging'
import * as Cause from 'effect/Cause'
import * as ErrorReporter from 'effect/ErrorReporter'
import type * as Fiber from 'effect/Fiber'
import * as Layer from 'effect/Layer'

export const RPC_DEFECT_EVENT = 'rpc.defect' as const

export type ErrorReportEmit = (level: LogLevel, event: string, fields: Record<string, unknown>) => void

const emitToOperationalLog: ErrorReportEmit = (level, event, fields) => safeLogOperationalEvent(level, event, fields)

/** Request fibers, causes and defect values another recorder already filed (the RpcInstrumentation
 * middleware's `rpc.request.defect`), so the reporter does not file the same defect a second time. The
 * fiber covers a defect that is not an object: the server re-wraps the cause before it reports it. Weak,
 * so nothing is retained past the request. */
const alreadyRecorded = new WeakSet<object>()

/**
 * Marks a request's defect as recorded. The middleware that logs `rpc.request.defect` with the method calls it;
 * the RpcServer then reports the same cause to the runtime's reporters, which skip it. A defect that escapes a
 * server without that middleware still reaches the reporter as `rpc.defect`.
 */
export function markDefectRecorded(cause: Cause.Cause<unknown>, fiber: Fiber.Fiber<unknown, unknown>): void {
  alreadyRecorded.add(fiber)
  alreadyRecorded.add(cause)
  for (const reason of cause.reasons) {
    if (Cause.isDieReason(reason) && typeof reason.defect === 'object' && reason.defect !== null)
      alreadyRecorded.add(reason.defect)
  }
}

/**
 * Reports defects that reach a built-in reporting boundary, such as an RpcServer request that ended in a defect
 * outside the handler's own RPC boundary. Typed failures are the wire contract and are expected, so only `Die`
 * reasons are reported, and an error marked with `ErrorReporter.ignore` is skipped. The record carries the
 * defect's code only; its message and stack stay out of the Operational log (ADR 0012). A defect the
 * RpcInstrumentation middleware already logged (see {@link markDefectRecorded}) is not filed again.
 */
export function operationalLogErrorReporter(emit: ErrorReportEmit = emitToOperationalLog): ErrorReporter.ErrorReporter {
  const reported = new WeakSet<object>()
  return {
    [ErrorReporter.TypeId]: ErrorReporter.TypeId,
    report({ cause, fiber }) {
      if (reported.has(cause) || alreadyRecorded.has(cause) || alreadyRecorded.has(fiber)) return
      reported.add(cause)
      for (const reason of cause.reasons) {
        if (!Cause.isDieReason(reason) || ErrorReporter.isIgnored(reason.defect)) continue
        if (typeof reason.defect === 'object' && reason.defect !== null && alreadyRecorded.has(reason.defect)) continue
        try {
          emit('error', RPC_DEFECT_EVENT, { code: errorCodeFor(reason.defect, 'defect') })
        } catch {
          /* reporting must never break the reporting fiber */
        }
      }
    },
  }
}

/** Installs the Operational log reporter for every fiber of the runtime it is provided to. */
export const OperationalLogErrorReporterLayer: Layer.Layer<never> = ErrorReporter.layer([operationalLogErrorReporter()])
