import { basename } from 'node:path'

export { errnoCodeFor as fileErrorCode } from '@watchtower/shared/logging'

/**
 * The scan runs on a worker without Electron, so file failures queue here and are drained into `oplog` events
 * afterwards.
 * Records carry provider, basename and a short code, never contents or full paths.
 */

export type QueuedLogLevel = 'info' | 'warn' | 'error'

export interface QueuedLogFields {
  op: string
  provider?: string
  file?: string
  model?: string
  code: string
  count?: number
}

export interface QueuedLogRecord {
  logEvent: string
  level: QueuedLogLevel
  fields: QueuedLogFields
}

const pending: QueuedLogRecord[] = []

export function queueLogRecord(record: QueuedLogRecord): void {
  pending.push(record)
}

export function takeQueuedLogRecords(): QueuedLogRecord[] {
  return pending.splice(0, pending.length)
}

/** Absolute paths embed usernames and must never leave the worker. */
export function logFileName(sourcePath: string): string {
  return basename(sourcePath)
}

export function reportProviderIssue(provider: string, code: string, sourcePath?: string): void {
  const fields: QueuedLogFields = { op: 'scan', provider, code }
  if (sourcePath) fields.file = logFileName(sourcePath)
  queueLogRecord({ logEvent: 'scan.file-error', level: 'warn', fields })
}
