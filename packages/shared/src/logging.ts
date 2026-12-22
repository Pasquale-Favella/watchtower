export type LogLevel = 'debug' | 'info' | 'warn' | 'error'
export type LogContext = 'main' | 'worker' | 'sidecar' | 'renderer'

const LOG_CONTEXTS = new Set<string>(['main', 'worker', 'sidecar', 'renderer'])
const ALLOWED_STRING_FIELDS = [
  'op',
  'code',
  'provider',
  'file',
  'method',
  'route',
  'kind',
  'label',
  'location',
  'model',
] as const
const ALLOWED_COUNT_FIELDS = ['count', 'ported', 'unparsed', 'failed', 'attempts'] as const
/** Kept out of the count fields because those are tallies. */
const ALLOWED_MEASURE_FIELDS = ['durationMs'] as const
const ALLOWED_NUMERIC_FIELDS = [...ALLOWED_COUNT_FIELDS, ...ALLOWED_MEASURE_FIELDS] as const

/**
 * Effect's trace and span ids are lowercase hex of 32 and 16 characters. Matched strictly: as plain
 * string fields they could carry prompt text.
 */
const ALLOWED_SPAN_ID_FIELDS = ['traceId', 'spanId', 'parentSpanId'] as const
const SPAN_ID_PATTERN = /^[0-9a-f]{1,64}$/

/**
 * Allowlisted by value, not by name, so free text cannot reach the log under these keys; any other
 * value is dropped. Copied by hand from the unions of the emitting code: a new union member is
 * dropped silently until it is added here.
 */
const ALLOWED_ENUM_FIELDS = {
  outcome: ['success', 'aborted', 'failed'],
  status: ['ready', 'warning', 'error', 'disabled'],
  reason: ['timeout'],
} as const

const ALLOWED_ENUM_VALUES: Readonly<Record<string, ReadonlySet<string>>> = Object.fromEntries(
  Object.entries(ALLOWED_ENUM_FIELDS).map(([key, values]) => [key, new Set<string>(values)] as const),
)

export function sanitizeOperationalRecord(
  event: string,
  fields: Record<string, unknown>,
  context: string,
): Record<string, unknown> {
  const record: Record<string, unknown> = {
    context: LOG_CONTEXTS.has(context) ? context : 'main',
    event,
  }
  for (const key of ALLOWED_STRING_FIELDS) {
    const value = fields[key]
    if (typeof value !== 'string') continue
    const trimmed = value.trim()
    const safeValue = key === 'file' ? (trimmed.split(/[\\/]/).pop() ?? '') : trimmed
    const capped = safeValue.slice(0, 200)
    if (capped) record[key] = capped
  }
  for (const key of ALLOWED_NUMERIC_FIELDS) {
    const value = fields[key]
    if (typeof value === 'number' && Number.isFinite(value) && value >= 0) record[key] = value
  }
  // After the string rules, so a name collision can only tighten the record.
  for (const key of ALLOWED_SPAN_ID_FIELDS) {
    const value = fields[key]
    if (typeof value === 'string' && SPAN_ID_PATTERN.test(value)) record[key] = value
  }
  // Last, so a name collision can only tighten the record.
  for (const [key, allowed] of Object.entries(ALLOWED_ENUM_VALUES)) {
    const value = fields[key]
    if (typeof value === 'string' && allowed.has(value)) record[key] = value
  }
  return record
}

export function errorCodeFor(err: unknown, fallback = 'failed'): string {
  // Prefers the errno code (EACCES, ENOENT), the most precise identifier; main and worker must log
  // the same failure with the same code.
  const errno = err && typeof err === 'object' && 'code' in err ? (err as { code?: unknown }).code : undefined
  if (typeof errno === 'string' && errno.trim()) return errno.trim()
  if (err instanceof Error && err.name && err.name !== 'Error') {
    const slug = err.name
      .replace(/Error$/, '')
      .replace(/[^a-z0-9]+/gi, '-')
      .replace(/^-+|-+$/g, '')
      .toLowerCase()
    if (slug) return slug
  }
  return fallback
}

export function errnoCodeFor(err: unknown, fallback = 'failed'): string {
  return errorCodeFor(err, fallback)
}
