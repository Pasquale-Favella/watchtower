import * as Cause from 'effect/Cause'
import * as ErrorReporter from 'effect/ErrorReporter'
import * as Layer from 'effect/Layer'

import { safeLogOperationalEvent } from '@/infrastructure/logging/operational-log.js'
import { errorCodeFor, type LogLevel } from '@/shared/logging.js'

export const RPC_DEFECT_EVENT = 'rpc.defect' as const

export type ErrorReportEmit = (level: LogLevel, event: string, fields: Record<string, unknown>) => void

const emitToOperationalLog: ErrorReportEmit = (level, event, fields) => safeLogOperationalEvent(level, event, fields)

/**
 * Reports defects that reach a built-in reporting boundary, such as an RpcServer request that ended in a defect
 * outside the handler's own RPC boundary. Typed failures are the wire contract and are expected, so only `Die`
 * reasons are reported, and an error marked with `ErrorReporter.ignore` is skipped. The record carries the
 * defect's code only; its message and stack stay out of the Operational log (ADR 0012).
 */
export function operationalLogErrorReporter(emit: ErrorReportEmit = emitToOperationalLog): ErrorReporter.ErrorReporter {
  const reported = new WeakSet<object>()
  return {
    [ErrorReporter.TypeId]: ErrorReporter.TypeId,
    report({ cause }) {
      if (reported.has(cause)) return
      reported.add(cause)
      for (const reason of cause.reasons) {
        if (!Cause.isDieReason(reason) || ErrorReporter.isIgnored(reason.defect)) continue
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
