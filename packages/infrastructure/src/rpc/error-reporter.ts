import { safeLogOperationalEvent } from '../logging/operational-log.js'
import { errorCodeFor, type LogLevel } from '@watchtower/shared/logging'
import * as Cause from 'effect/Cause'
import * as ErrorReporter from 'effect/ErrorReporter'
import type * as Fiber from 'effect/Fiber'
import * as Layer from 'effect/Layer'

export const RPC_DEFECT_EVENT = 'rpc.defect' as const

export type ErrorReportEmit = (level: LogLevel, event: string, fields: Record<string, unknown>) => void

const emitToOperationalLog: ErrorReportEmit = (level, event, fields) => safeLogOperationalEvent(level, event, fields)

/**
 * Defects the RpcInstrumentation middleware already logged, so the reporter does not file them twice. The fiber
 * covers a defect that is not an object, since the server re-wraps the cause.
 */
const alreadyRecorded = new WeakSet<object>()

export function markDefectRecorded(cause: Cause.Cause<unknown>, fiber: Fiber.Fiber<unknown, unknown>): void {
  alreadyRecorded.add(fiber)
  alreadyRecorded.add(cause)
  for (const reason of cause.reasons) {
    if (Cause.isDieReason(reason) && typeof reason.defect === 'object' && reason.defect !== null)
      alreadyRecorded.add(reason.defect)
  }
}

/**
 * Typed failures are the wire contract, so only `Die` reasons are reported. The record carries the defect's code
 * only, never its message or stack (ADR 0012).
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
          /* Reporting must never break the reporting fiber. */
        }
      }
    },
  }
}

export const OperationalLogErrorReporterLayer: Layer.Layer<never> = ErrorReporter.layer([operationalLogErrorReporter()])
