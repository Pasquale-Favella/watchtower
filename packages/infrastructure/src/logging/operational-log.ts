import {
  closeSync,
  existsSync,
  mkdirSync,
  openSync,
  readdirSync,
  renameSync,
  rmSync,
  statSync,
  writeSync,
} from 'node:fs'
import { join } from 'node:path'

import { errorCodeFor, type LogContext, type LogLevel, sanitizeOperationalRecord } from '@watchtower/shared/logging'
import * as Cause from 'effect/Cause'
import * as Context from 'effect/Context'
import * as Effect from 'effect/Effect'
import * as Exit from 'effect/Exit'
import * as Layer from 'effect/Layer'
import * as EffectLogger from 'effect/Logger'
import type * as EffectLogLevel from 'effect/LogLevel'
import * as Metric from 'effect/Metric'
import * as Option from 'effect/Option'
import * as References from 'effect/References'
import * as Tracer from 'effect/Tracer'

/**
 * `sanitizeOperationalRecord` is the security boundary: its field allowlist drops everything else before a byte
 * reaches the file, so prompts, paths and ledger facts cannot get out (ADR 0012, ADR 0029). Only main writes this
 * file; other processes forward their records to it.
 */

export const OPERATIONAL_LOG_FILE = 'operational.log'
const DEFAULT_ROLL_SIZE = '5m'
/** Rotated files kept beside the active one: about 15 MB in total. */
const DEFAULT_ROLL_COUNT = 2
/** `operational.log.1` is the newest generation. */
const escapeRegExp = (text: string): string => text.replace(/[.*+?^${}()|[\]\\]/g, match => `\\${match}`)

const DEFAULT_LOG_EVENT = 'effect.log'
const LEVEL_RANK: Readonly<Record<LogLevel, number>> = { debug: 10, info: 20, warn: 30, error: 40 }

export interface OperationalLogOptions {
  logDir: string
  isPackaged: boolean
  /**
   * One per process sharing a directory: the server writes `operational.log`, the desktop shell its own (ADR 0060).
   */
  fileName?: string
  /** The server keeps stdout for its launcher, so it echoes to stderr. */
  echoTo?: 'stdout' | 'stderr'
  /** Rotation overrides for tests only. */
  size?: string | number
  count?: number
}

export type { LogContext, LogLevel } from '@watchtower/shared/logging'

/** A bare number is megabytes; a `b`, `k`, `m` or `g` suffix picks another unit. */
function parseRollSize(size: string | number): number {
  if (typeof size === 'number') return size * 1024 * 1024
  const match = /^([\d.]+)(\w?)$/.exec(size)
  const value = match?.[1] === undefined ? Number.NaN : Number(match[1])
  const unit = match?.[2]?.toLowerCase()
  const multiplier = unit === 'g' ? 1024 ** 3 : unit === 'k' ? 1024 : unit === 'b' ? 1 : 1024 * 1024
  return value * multiplier
}

function rotationLimit(count: number | undefined): number {
  return count !== undefined && Number.isFinite(count) && count >= 1 ? Math.floor(count) : DEFAULT_ROLL_COUNT
}

/**
 * Synchronous and unbuffered because readers poll the file while the app runs. `writeSync` appends whole lines, so
 * every line stays parseable across a rotation. Never throws, even in a fiber finalizer or when the disk fails.
 */
class OperationalLogWriter {
  private readonly dir: string
  private readonly file: string
  private readonly maxBytes: number
  private readonly keep: number
  private readonly minRank: number
  private readonly echo: NodeJS.WriteStream | null
  private readonly fileName: string
  private readonly rotatedPattern: RegExp
  private fd: number | null = null
  private bytes = 0

  constructor(opts: OperationalLogOptions) {
    this.dir = opts.logDir
    this.fileName = opts.fileName ?? OPERATIONAL_LOG_FILE
    this.file = join(opts.logDir, this.fileName)
    this.rotatedPattern = new RegExp(`^${escapeRegExp(this.fileName)}\\.(\\d+)$`)
    const size = parseRollSize(opts.size ?? DEFAULT_ROLL_SIZE)
    this.maxBytes = Number.isFinite(size) && size > 0 ? size : parseRollSize(DEFAULT_ROLL_SIZE)
    this.keep = rotationLimit(opts.count)
    this.minRank = LEVEL_RANK[opts.isPackaged ? 'info' : 'debug']
    this.echo = opts.isPackaged ? null : opts.echoTo === 'stderr' ? process.stderr : process.stdout
    mkdirSync(this.dir, { recursive: true })
    this.prune()
    this.reopen()
  }

  write(level: LogLevel, event: string, fields: Record<string, unknown>, context: LogContext): void {
    try {
      if (LEVEL_RANK[level] < this.minRank) return
      const time = new Date().toISOString()
      const record = { time, level, ...sanitizeOperationalRecord(event, fields, context) }
      const line = `${JSON.stringify(record)}\n`
      const bytes = Buffer.byteLength(line)
      if (this.fd === null) this.reopen()
      // Checked before the append, so the active file overshoots its ceiling only when a single record is larger.
      if (this.fd === null) return
      if (this.bytes > 0 && this.bytes + bytes > this.maxBytes) this.rotate()
      writeSync(this.fd, line)
      this.bytes += bytes
      this.echo?.write(`[${time.slice(11, 23)}] ${level.toUpperCase()}: ${line}`)
    } catch {
      /* A log must never break its caller. */
    }
  }

  close(): void {
    if (this.fd === null) return
    try {
      closeSync(this.fd)
    } catch {
      /* Best effort. */
    }
    this.fd = null
  }

  /** Adopts the current size, so a re-init does not restart the ceiling at zero. */
  private reopen(): void {
    const fd = openSync(this.file, 'a')
    this.fd = fd
    try {
      this.bytes = statSync(this.file).size
    } catch {
      this.bytes = 0
    }
  }

  /** The descriptor is closed first because Windows refuses to rename an open file; the next `write` reopens it. */
  private rotate(): void {
    this.close()
    this.bytes = 0
    try {
      for (let index = this.keep; index >= 1; index -= 1) {
        const from = index === 1 ? this.file : join(this.dir, `${this.fileName}.${index - 1}`)
        const to = join(this.dir, `${this.fileName}.${index}`)
        if (index === this.keep) rmSync(to, { force: true })
        if (existsSync(from)) renameSync(from, to)
      }
      this.prune()
    } catch {
      /* Best effort: a failed rename costs a file, never a record. */
    }
  }

  /** Also runs on boot, so a quota smaller than a previous run's cannot leave old generations behind. */
  private prune(): void {
    for (const entry of readdirSync(this.dir)) {
      const match = this.rotatedPattern.exec(entry)
      if (match && Number(match[1]) > this.keep) rmSync(join(this.dir, entry), { force: true })
    }
  }
}

let active: OperationalLogWriter | null = null
/** Kept so a record written after `closeOperationalLog` still lands. */
let retired: OperationalLogWriter | null = null

/** Never rejects: an unopenable directory leaves logging inert rather than failing the boot. */
export async function initOperationalLog(opts: OperationalLogOptions): Promise<void> {
  const previous = active
  active = null
  retired = null
  try {
    previous?.close()
  } catch {
    /* Best effort. */
  }
  try {
    active = new OperationalLogWriter(opts)
  } catch {
    /* Logging must never break boot. */
  }
}

/** Never throws, so callers without a runtime can call it directly. */
export function logOperationalEvent(
  level: LogLevel,
  event: string,
  fields: Record<string, unknown> = {},
  context: LogContext = 'main',
): void {
  const writer = active
  if (!writer) return
  writer.write(level, event, fields, context)
}

export const logCodeFor = errorCodeFor

function emitSafe(
  level: LogLevel,
  event: string,
  fields: Record<string, unknown> = {},
  context: LogContext = 'main',
): void {
  try {
    logOperationalEvent(level, event, fields, context)
  } catch {
    /* Logging must never break callers. */
  }
}

/** Records the operation name and code only, never the message. */
export function logIpcError(op: string, err: unknown): void {
  emitSafe('error', 'ipc.error', { op, code: logCodeFor(err) })
}

export function safeLogOperationalEvent(
  level: LogLevel,
  event: string,
  fields: Record<string, unknown> = {},
  context: LogContext = 'main',
): void {
  emitSafe(level, event, fields, context)
}

export function closeOperationalLog(): void {
  const previous = active
  active = null
  retired = previous ?? retired
  try {
    previous?.close()
  } catch {
    /* Best effort. */
  }
}

/**
 * The exit watchdog reports after the quit closed the log. The file is reopened for this one line and closed again.
 * Never throws.
 */
export function logOperationalEventAfterClose(
  level: LogLevel,
  event: string,
  fields: Record<string, unknown> = {},
  context: LogContext = 'main',
): void {
  const writer = active ?? retired
  if (!writer) return
  writer.write(level, event, fields, context)
  if (writer !== active) writer.close()
}

/**
 * Domain code logs with `Effect.log*` and `Effect.annotateLogs`, not with this service. No network exporter: the
 * app is local-first (ADR 0012).
 */
export interface OperationalLogSink {
  emit(level: LogLevel, event: string, fields: Record<string, unknown>, context: LogContext): void
}

/** Metric names also name their log records, which carry deltas. */
export const SCAN_DURATION_COUNTER = 'scan.duration' as const
export const FETCH_TIMEOUT_COUNTER = 'fetch.timeout' as const
export const PROBE_OUTCOME_COUNTER = 'probe.outcome' as const

export type OperationalLogCounter =
  typeof SCAN_DURATION_COUNTER | typeof FETCH_TIMEOUT_COUNTER | typeof PROBE_OUTCOME_COUNTER

function liveEmit(level: LogLevel, event: string, fields: Record<string, unknown>, context: LogContext): void {
  safeLogOperationalEvent(level, event, fields, context)
}

function makeOperationalLogImpl(sink: OperationalLogSink, defaultContext: LogContext = 'main') {
  const emitSafely = (
    level: LogLevel,
    event: string,
    fields: Record<string, unknown>,
    context: LogContext,
  ): Effect.Effect<void> =>
    Effect.sync(() => {
      try {
        sink.emit(level, event, fields, context)
      } catch {
        /* Logging must never break callers. */
      }
    })

  const log = Effect.fnUntraced(function* (
    level: LogLevel,
    event: string,
    fields: Record<string, unknown> = {},
    context: LogContext = defaultContext,
  ) {
    yield* emitSafely(level, event, fields, context)
  })

  const incrementCounter = Effect.fnUntraced(function* (
    name: OperationalLogCounter,
    amount = 1,
    fields: Record<string, unknown> = {},
  ) {
    yield* Metric.update(Metric.counter(name), amount)
    yield* emitSafely('info', name, { ...fields, count: amount }, defaultContext)
  })

  const recordGauge = Effect.fnUntraced(function* (name: string, value: number, fields: Record<string, unknown> = {}) {
    yield* Metric.update(Metric.gauge(name), value)
    yield* emitSafely('info', name, { ...fields, count: value }, defaultContext)
  })

  return { log, incrementCounter, recordGauge }
}

const liveSink: OperationalLogSink = { emit: liveEmit }
const liveOperationalLog = makeOperationalLogImpl(liveSink)

export class OperationalLog extends Context.Service<
  OperationalLog,
  {
    readonly log: (
      level: LogLevel,
      event: string,
      fields?: Record<string, unknown>,
      context?: LogContext,
    ) => Effect.Effect<void>
    readonly incrementCounter: (
      name: OperationalLogCounter,
      amount?: number,
      fields?: Record<string, unknown>,
    ) => Effect.Effect<void>
    readonly recordGauge: (name: string, value: number, fields?: Record<string, unknown>) => Effect.Effect<void>
  }
>()('watchtower/main/OperationalLog') {
  static readonly layer = Layer.succeed(OperationalLog, OperationalLog.of(liveOperationalLog))

  static readonly layerWithSink = (
    sink: OperationalLogSink,
    context: LogContext = 'main',
  ): Layer.Layer<OperationalLog> =>
    Layer.succeed(OperationalLog, OperationalLog.of(makeOperationalLogImpl(sink, context)))
}

export type OperationalLogService = OperationalLog['Service']

export const OperationalLogMetricLayer = Layer.sync(Metric.MetricRegistry, () => new Map())

function mapEffectLogLevel(level: EffectLogLevel.LogLevel): LogLevel | null {
  switch (level) {
    case 'Fatal':
    case 'Error':
      return 'error'
    case 'Warn':
      return 'warn'
    case 'Info':
      return 'info'
    case 'Debug':
    case 'Trace':
    case 'All':
      return 'debug'
    case 'None':
      return null
    default:
      return 'info'
  }
}

function renderEffectMessage(message: unknown): string {
  try {
    const parts = Array.isArray(message) ? message : [message]
    return parts
      .map(part => {
        if (typeof part === 'string') return part
        if (typeof part === 'number' || typeof part === 'boolean' || typeof part === 'bigint') return String(part)
        if (part === null || part === undefined) return ''
        try {
          const json = JSON.stringify(part)
          return typeof json === 'string' ? json : String(part)
        } catch {
          return String(part)
        }
      })
      .join(' ')
      .trim()
  } catch {
    return ''
  }
}

/** An unreadable fiber costs the annotations, never the record. */
function currentLogAnnotations(fiber: {
  getRef(reference: typeof References.CurrentLogAnnotations): unknown
}): Record<string, unknown> {
  try {
    const annotations = fiber.getRef(References.CurrentLogAnnotations)
    if (annotations && typeof annotations === 'object') return annotations as Record<string, unknown>
  } catch {
    /* Annotations are best effort. */
  }
  return {}
}

function annotationString(value: unknown): string | undefined {
  return typeof value === 'string' && value.trim() ? value : undefined
}

/**
 * `Effect.log` has no field bag, so a call site passes its record as annotations; `event` and `context` are pulled
 * out as the record's own columns and the rest goes through the sanitizer. The message is filed as `label` only
 * when it says more than the event name. A cause files only its code, never its message.
 */
export function makeOperationalLogLogger(
  sink: OperationalLogSink = liveSink,
  defaultContext: LogContext = 'main',
): EffectLogger.Logger<unknown, void> {
  return EffectLogger.make(options => {
    try {
      const level = mapEffectLogLevel(options.logLevel)
      if (level === null) return
      const annotations = currentLogAnnotations(options.fiber)
      const event = annotationString(annotations['event']) ?? DEFAULT_LOG_EVENT
      const fields: Record<string, unknown> = {}
      const label = renderEffectMessage(options.message)
      if (label && label !== event) fields['label'] = label
      for (const [key, value] of Object.entries(annotations)) {
        if (key === 'event' || key === 'context') continue
        fields[key] = value
      }
      try {
        if (options.cause && options.cause.reasons.length > 0) {
          fields['code'] = errorCodeFor(Cause.squash(options.cause))
        }
      } catch {
        /* The cause code is best effort. */
      }
      // The sanitizer falls back to `main` for an unrecognised context.
      const context = (annotationString(annotations['context']) ?? defaultContext) as LogContext
      sink.emit(level, event, fields, context)
    } catch {
      /* Logging must never break callers, including inside fibers. */
    }
  })
}

export const OperationalLogLogger = makeOperationalLogLogger()

/**
 * Replaces the default loggers, so nothing is duplicated on the console. The minimum is `Debug` because the writer
 * enforces the file level.
 */
export const OperationalLogLoggerLayer = EffectLogger.layer([OperationalLogLogger]).pipe(
  Layer.provideMerge(Layer.succeed(References.MinimumLogLevel, 'Debug')),
)

export function operationalLogLoggerLayerWithSink(sink: OperationalLogSink, context: LogContext): Layer.Layer<never> {
  return EffectLogger.layer([makeOperationalLogLogger(sink, context)]).pipe(
    Layer.provideMerge(Layer.succeed(References.MinimumLogLevel, 'Debug')),
  )
}

/**
 * Without a `Tracer`, Effect builds native spans and drops them. Each span end files one `debug` record, which
 * packaged builds drop; attributes pass through the sanitizer's allowlist.
 */
export const SPAN_EVENT = 'effect.span' as const

const NANOS_PER_MS = 1_000_000
const MS_DECIMALS = 3

function spanDurationMs(startTime: bigint, endTime: bigint): number {
  const nanos = Number(endTime - startTime)
  if (!Number.isFinite(nanos) || nanos <= 0) return 0
  return Number((nanos / NANOS_PER_MS).toFixed(MS_DECIMALS))
}

class OperationalLogSpan extends Tracer.NativeSpan {
  readonly logContext: LogContext
  readonly sink: OperationalLogSink

  constructor(
    options: ConstructorParameters<typeof Tracer.NativeSpan>[0],
    logContext: LogContext,
    sink: OperationalLogSink,
  ) {
    super(options)
    this.logContext = logContext
    this.sink = sink
  }

  override end(endTime: bigint, exit: Exit.Exit<unknown, unknown>): void {
    // Per-statement SQL spans are too granular for the bounded log; parent spans retain timing and failures.
    if (this.name !== 'sql.execute' && !this.attributes.has('effect.sql.method')) emitSpanEnd(this, endTime, exit)
    super.end(endTime, exit)
  }
}

function emitSpanEnd(span: OperationalLogSpan, endTime: bigint, exit: Exit.Exit<unknown, unknown>): void {
  try {
    const fields: Record<string, unknown> = {}
    // Attributes go first so they can never overwrite the span's own name, ids or duration.
    for (const [key, value] of span.attributes) fields[key] = value
    fields['op'] = span.name
    fields['kind'] = span.kind
    fields['durationMs'] = spanDurationMs(span.startTime, endTime)
    fields['traceId'] = span.traceId
    fields['spanId'] = span.spanId
    const parent = Option.getOrUndefined(span.parent)
    if (parent) fields['parentSpanId'] = parent.spanId
    // The failure channel carries user and ledger data, so an `Exit` is never rendered: only its error code is
    // filed.
    try {
      if (Exit.isFailure(exit)) fields['code'] = errorCodeFor(Cause.squash(exit.cause))
    } catch {
      /* The cause code is best effort. */
    }
    span.sink.emit('debug', SPAN_EVENT, fields, span.logContext)
  } catch {
    /* Tracing must never break callers, including inside fibers. */
  }
}

export const makeOperationalLogTracer = (context: LogContext, sink: OperationalLogSink = liveSink): Tracer.Tracer =>
  Tracer.make({
    span: options => new OperationalLogSpan(options, context, sink),
  })

/** Install it in both the main and worker runtimes, or the spans of the other one are lost. */
export const OperationalLogTracerLayer = (context: LogContext, sink: OperationalLogSink = liveSink) =>
  Layer.succeed(Tracer.Tracer, makeOperationalLogTracer(context, sink))
