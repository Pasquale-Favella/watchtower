import { basename } from 'node:path'

import * as Effect from 'effect/Effect'
import * as Option from 'effect/Option'
import * as Result from 'effect/Result'
import * as Schema from 'effect/Schema'
import * as Stream from 'effect/Stream'
import { createReadStream, readFileSync, statSync } from 'fs'
import { readFile, stat } from 'fs/promises'

import { AppConfig } from '../config/app-config.js'
import { type AppPaths, overrideFor } from '../config/environment.js'
import { logFileName, queueLogRecord } from './file-errors.js'

// Well below V8's 512 MB string limit. Use readSessionLinesStream() for larger files.
export const MAX_SESSION_FILE_BYTES = 128 * 1024 * 1024
export const LARGE_STREAM_LINE_BYTES = 32 * 1024

// Codex sessions routinely reach several GB, so this only stops pathological inputs.
export const MAX_STREAM_SESSION_FILE_BYTES = 4 * 1024 * 1024 * 1024

/** Only `1` enables it; `true` and `yes` do not. */
function verbose(paths: AppPaths | undefined): boolean {
  return paths !== undefined && overrideFor(paths, 'WATCHTOWER_VERBOSE') === '1'
}

/**
 * Optional so that a diagnostic does not add a service requirement to every provider parser; without `AppConfig`
 * nothing is logged.
 */
const diagnosticPaths: Effect.Effect<AppPaths | undefined> = Effect.map(Effect.serviceOption(AppConfig), config =>
  Option.isSome(config) ? config.value.paths : undefined,
)

function warn(paths: AppPaths | undefined, msg: string): void {
  if (verbose(paths)) process.stderr.write(`watchtower: ${msg}\n`)
}

/** Absolute paths embed usernames, so not even verbose output prints them. */
function shortPath(filePath: string): string {
  return basename(filePath)
}

// Never verbose-gated: a dropped session file silently understates usage.
function notice(filePath: string, code: string): void {
  queueLogRecord({
    logEvent: 'scan.file-error',
    level: 'warn',
    fields: { op: 'scan', file: logFileName(filePath), code },
  })
}

export const readSessionFileEffect = Effect.fn('readSessionFile')(function* (
  filePath: string,
  encoding: BufferEncoding = 'utf-8',
): Effect.fn.Return<string | null, Error> {
  const paths = yield* diagnosticPaths
  const statResult = yield* Effect.uninterruptible(
    Effect.result(Effect.tryPromise({ try: () => stat(filePath), catch: toError })),
  )
  if (Result.isFailure(statResult)) {
    warn(paths, `stat failed for ${shortPath(filePath)}: ${errorCode(statResult.failure)}`)
    return null
  }
  const size = statResult.success.size
  if (size > MAX_SESSION_FILE_BYTES) {
    warn(paths, `skipped oversize file ${shortPath(filePath)} (${size} bytes > cap ${MAX_SESSION_FILE_BYTES})`)
    return null
  }

  const readResult = yield* Effect.uninterruptible(
    Effect.result(Effect.tryPromise({ try: () => readFile(filePath, { encoding }), catch: toError })),
  )
  if (Result.isFailure(readResult)) {
    warn(paths, `read failed for ${shortPath(filePath)}: ${errorCode(readResult.failure)}`)
    return null
  }
  return readResult.success
})

export function readSessionFileSync(filePath: string, paths: AppPaths): string | null {
  let size: number
  try {
    size = statSync(filePath).size
  } catch (err) {
    warn(paths, `stat failed for ${shortPath(filePath)}: ${(err as NodeJS.ErrnoException).code ?? 'unknown'}`)
    return null
  }

  if (size > MAX_SESSION_FILE_BYTES) {
    warn(paths, `skipped oversize file ${shortPath(filePath)} (${size} bytes > cap ${MAX_SESSION_FILE_BYTES})`)
    return null
  }

  try {
    return readFileSync(filePath, 'utf-8')
  } catch (err) {
    warn(paths, `read failed for ${shortPath(filePath)}: ${(err as NodeJS.ErrnoException).code ?? 'unknown'}`)
    return null
  }
}

export type SessionLine = string | Buffer

export class SessionLineReadError extends Schema.TaggedError<SessionLineReadError>()('SessionLineReadError', {
  cause: Schema.Defect(),
}) {}

type ReadSessionLinesOptions = {
  largeLineAsBuffer?: boolean
  largeLineThresholdBytes?: number
  startByteOffset?: number
  byteOffsetTracker?: { lastCompleteLineOffset: number }
  maxBytes?: number
  preserveEmptyLines?: boolean
  readFailure?: 'fail'
}

/** The stream scope owns the ReadStream until its native `close` event has fired. */
export function readSessionLinesStream(
  filePath: string,
  shouldSkipHead?: (head: string) => boolean,
  options: ReadSessionLinesOptions = {},
): Stream.Stream<SessionLine, Error> {
  const scoped = Stream.unwrap(
    Effect.gen(function* () {
      const paths = yield* diagnosticPaths
      const maxBytes = options.maxBytes ?? MAX_STREAM_SESSION_FILE_BYTES
      if (maxBytes !== Infinity) {
        const statResult = yield* Effect.uninterruptible(
          Effect.result(Effect.tryPromise({ try: () => stat(filePath), catch: toError })),
        )
        if (Result.isFailure(statResult)) {
          warn(paths, `stat failed for ${shortPath(filePath)}: ${errorCode(statResult.failure)}`)
          if (options.readFailure === 'fail') return yield* new SessionLineReadError({ cause: statResult.failure })
          return Stream.empty
        }
        const size = statResult.success.size

        if (size > maxBytes) {
          notice(filePath, 'oversize')
          return Stream.empty
        }
      }

      const owned = yield* Effect.acquireRelease(
        Effect.try({
          try: () =>
            (() => {
              const stream = createReadStream(filePath, {
                ...(options.startByteOffset !== undefined ? { start: options.startByteOffset } : {}),
              })
              const iterator = splitNativeSessionLines(stream, filePath, shouldSkipHead, options, paths)[
                Symbol.asyncIterator
              ]()
              return { stream, iterator }
            })(),
          catch: cause => (options.readFailure === 'fail' ? new SessionLineReadError({ cause }) : toError(cause)),
        }),
        resource =>
          Effect.promise(async () => {
            if (!resource.stream.closed) {
              const closed = new Promise<void>(resolve => resource.stream.once('close', resolve))
              resource.stream.destroy()
              await closed
            }
            await resource.iterator.return?.(undefined)
          }),
      )
      return Stream.unfold(owned.iterator, iterator =>
        Effect.tryPromise({ try: () => iterator.next(), catch: toError }).pipe(
          Effect.map(next => (next.done ? undefined : ([next.value, iterator] as const))),
        ),
      )
    }),
  )
  return Stream.scoped(scoped)
}

function toError(cause: unknown): Error {
  return cause instanceof Error ? cause : new Error(String(cause))
}

function errorCode(error: unknown): string {
  return typeof error === 'object' && error !== null && 'code' in error && typeof error.code === 'string'
    ? error.code
    : 'unknown'
}

async function* splitNativeSessionLines(
  stream: ReturnType<typeof createReadStream>,
  filePath: string,
  shouldSkipHead: ((head: string) => boolean) | undefined,
  options: ReadSessionLinesOptions,
  paths: AppPaths | undefined,
): AsyncGenerator<SessionLine> {
  const SKIP_HEAD = 2048
  const largeLineThreshold = options.largeLineThresholdBytes ?? LARGE_STREAM_LINE_BYTES
  const formatLine = (buf: Buffer, lineLen: number, head?: string): SessionLine => {
    if (options.largeLineAsBuffer && lineLen > largeLineThreshold) return buf
    return head !== undefined && lineLen <= SKIP_HEAD ? head : buf.toString('utf-8')
  }
  let parts: Buffer[] = []
  let len = 0
  let skipping = false
  let headChecked = false
  let chunkBase = options.startByteOffset ?? 0
  const tracker = options.byteOffsetTracker

  try {
    for await (const raw of stream) {
      const chunk = raw as Buffer
      let pos = 0
      while (pos < chunk.length) {
        const nl = chunk.indexOf(0x0a, pos)
        if (skipping) {
          if (nl === -1) pos = chunk.length
          else {
            if (tracker) tracker.lastCompleteLineOffset = chunkBase + nl + 1
            skipping = false
            pos = nl + 1
          }
          continue
        }
        if (nl !== -1) {
          if (pos < nl) {
            parts.push(chunk.subarray(pos, nl))
            len += nl - pos
          }
          pos = nl + 1
          if (tracker) tracker.lastCompleteLineOffset = chunkBase + pos
          if (len === 0) {
            parts = []
            headChecked = false
            if (options.preserveEmptyLines) yield ''
            continue
          }
          const buf = parts.length === 1 ? parts[0]! : Buffer.concat(parts, len)
          const lineLen = len
          parts = []
          len = 0
          headChecked = false
          if (shouldSkipHead) {
            const head = lineLen > SKIP_HEAD ? buf.subarray(0, SKIP_HEAD).toString('utf-8') : buf.toString('utf-8')
            if (shouldSkipHead(head)) continue
            yield formatLine(buf, lineLen, head)
          } else yield formatLine(buf, lineLen)
        } else {
          const slice = chunk.subarray(pos)
          parts.push(slice)
          len += slice.length
          pos = chunk.length
          if (shouldSkipHead && !headChecked && len >= SKIP_HEAD) {
            headChecked = true
            const headBuf =
              parts.length === 1 ? parts[0]!.subarray(0, SKIP_HEAD) : Buffer.concat(parts, len).subarray(0, SKIP_HEAD)
            if (shouldSkipHead(headBuf.toString('utf-8'))) {
              skipping = true
              parts = []
              len = 0
            }
          }
        }
      }
      chunkBase += chunk.length
    }
    if (!skipping && len > 0) {
      const buf = parts.length === 1 ? parts[0]! : Buffer.concat(parts, len)
      const lineLen = len
      if (shouldSkipHead) {
        const head = lineLen > SKIP_HEAD ? buf.subarray(0, SKIP_HEAD).toString('utf-8') : buf.toString('utf-8')
        if (!shouldSkipHead(head)) yield formatLine(buf, lineLen, head)
      } else yield formatLine(buf, lineLen)
    }
  } catch (error) {
    warn(paths, `stream read failed for ${shortPath(filePath)}: ${errorCode(error)}`)
    if (options.readFailure === 'fail') throw new SessionLineReadError({ cause: error })
  }
}
