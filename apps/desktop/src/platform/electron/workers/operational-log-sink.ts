import { sanitizeOperationalRecord } from '@watchtower/shared/logging'
import type { OperationalLogSink } from '@watchtower/infrastructure/logging/operational-log'
import type { DbWorkerEvent } from '@/platform/electron/workers/protocol.js'

/** Forward sanitized records to the main-owned writer over the existing channel. */
export function makeWorkerOperationalLogSink(emit: (event: DbWorkerEvent) => void): OperationalLogSink {
  return {
    emit(level, logEvent, fields) {
      const record = sanitizeOperationalRecord(logEvent, fields, 'worker')
      const safeFields: Record<string, string | number> = {}
      for (const [key, value] of Object.entries(record)) {
        if (key !== 'context' && key !== 'event' && (typeof value === 'string' || typeof value === 'number')) {
          safeFields[key] = value
        }
      }
      emit({ event: 'oplog', level, logEvent, fields: safeFields })
    },
  }
}
