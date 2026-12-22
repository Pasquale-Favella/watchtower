import { randomUUID } from 'node:crypto'
import { createWriteStream, mkdirSync } from 'node:fs'
import { homedir } from 'node:os'
import { join } from 'node:path'

import type { CanUseTool, Query, SDKUserMessage } from '@anthropic-ai/claude-agent-sdk'
import * as Clock from 'effect/Clock'
import * as Effect from 'effect/Effect'
import type * as Scope from 'effect/Scope'
import * as Stream from 'effect/Stream'

import { AppConfig } from '../../config/app-config.js'
import type { ClaudeAgentSdk } from './claude/driver.js'
import type { JsonRpcTransport } from './json-rpc.js'

/**
 * Development only, off unless `WATCHTOWER_DRIVER_TRANSCRIPTS_DIR` is set (`tests/support/replay/README.md`).
 * Secrets are scrubbed before a frame reaches the disk, and a failed write never affects the driver.
 */

export type TranscriptDirection = 'in' | 'out'

export interface TranscriptRecorder {
  readonly record: (dir: TranscriptDirection, frame: unknown, channel?: string) => void
  readonly close: () => void
}

export interface TranscriptFiles {
  readonly open: (driver: string) => TranscriptRecorder
}

const REDACTED = '[redacted]'
const SECRET_KEY = /authorization|cookie|token|secret|password|api[-_]?key|credential/i
const SECRET_PATTERNS: ReadonlyArray<readonly [RegExp, string]> = [
  [/Bearer\s+[A-Za-z0-9._~+/=-]+/g, `Bearer ${REDACTED}`],
  [/\bsk-[A-Za-z0-9_-]{16,}/g, REDACTED],
  [/\bgh[pousr]_[A-Za-z0-9]{20,}/g, REDACTED],
  [/\beyJ[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}/g, REDACTED],
]

const escapeRegExp = (value: string) => value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')

/**
 * Covers string values under credential-like keys, bearer tokens, API key and JWT shapes, the given known secrets,
 * and the home directory (written as `~`).
 */
export function scrubTranscriptFrame(
  frame: unknown,
  options: { readonly secrets?: ReadonlyArray<string>; readonly home?: string } = {},
): unknown {
  const secrets = (options.secrets ?? []).filter(secret => secret.length >= 8)
  const homes = options.home ? [options.home, options.home.replaceAll('\\', '/')] : []
  const scrubText = (text: string): string => {
    let next = text
    for (const secret of secrets) next = next.replaceAll(secret, REDACTED)
    for (const [pattern, replacement] of SECRET_PATTERNS) next = next.replace(pattern, replacement)
    for (const home of homes) if (home.length > 1) next = next.replace(new RegExp(escapeRegExp(home), 'gi'), '~')
    return next
  }
  const walk = (value: unknown, key: string | undefined): unknown => {
    if (typeof value === 'string') return key !== undefined && SECRET_KEY.test(key) ? REDACTED : scrubText(value)
    if (Array.isArray(value)) return value.map(item => walk(item, undefined))
    if (value !== null && typeof value === 'object')
      return Object.fromEntries(Object.entries(value).map(([name, item]) => [name, walk(item, name)]))
    return value
  }
  return walk(frame, undefined)
}

export interface TranscriptSink {
  readonly write: (line: string) => void
  readonly end: () => void
}

export function makeTranscriptRecorder(
  sink: TranscriptSink,
  now: () => number,
  scrub: { readonly secrets?: ReadonlyArray<string>; readonly home?: string } = {},
): TranscriptRecorder {
  let open = true
  let last: number | undefined
  return {
    record: (dir, frame, channel) => {
      if (!open) return
      const at = now()
      const line = {
        dir,
        ...(channel === undefined ? {} : { channel }),
        frame: scrubTranscriptFrame(frame, scrub),
        ...(last === undefined ? {} : { delayMs: at - last }),
      }
      last = at
      sink.write(`${JSON.stringify(line)}\n`)
    },
    close: () => {
      if (!open) return
      open = false
      sink.end()
    },
  }
}

const discardingSink: TranscriptSink = { write: () => undefined, end: () => undefined }

/** Never throws: a file that cannot be created or written records nothing. */
function fileSink(path: string): TranscriptSink {
  try {
    let stream: ReturnType<typeof createWriteStream> | undefined = createWriteStream(path, { flags: 'wx', mode: 0o600 })
    stream.on('error', () => {
      stream = undefined
    })
    return { write: line => void stream?.write(line), end: () => void stream?.end() }
  } catch {
    return discardingSink
  }
}

export const makeTranscriptFiles: (
  directory: string,
  secrets?: ReadonlyArray<string>,
) => Effect.Effect<TranscriptFiles> = Effect.fn('TranscriptRecording.makeTranscriptFiles')(function* (
  directory: string,
  secrets: ReadonlyArray<string> = [],
) {
  const clock = yield* Clock.Clock
  const home = homedir()
  return {
    open: driver => {
      let sink = discardingSink
      try {
        mkdirSync(directory, { recursive: true })
        sink = fileSink(
          join(directory, `${driver}-${clock.currentTimeMillisUnsafe()}-${randomUUID().slice(0, 8)}.ndjson`),
        )
      } catch {
        /* Recording is best effort. */
      }
      return makeTranscriptRecorder(sink, () => clock.currentTimeMillisUnsafe(), { secrets, home })
    },
  }
})

export const transcriptFilesFromConfig: Effect.Effect<TranscriptFiles | undefined> = Effect.gen(function* () {
  const config = yield* Effect.serviceOption(AppConfig)
  const directory = config._tag === 'Some' ? config.value.features.driverTranscriptsDir : undefined
  return directory ? yield* makeTranscriptFiles(directory) : undefined
})

/** A line that is not JSON is stray process output and is skipped. */
function lineRecorder(record: (frame: unknown) => void) {
  const decoder = new TextDecoder()
  let buffered = ''
  return (bytes: Uint8Array) => {
    buffered += decoder.decode(bytes, { stream: true })
    const lines = buffered.split('\n')
    buffered = lines.pop() ?? ''
    for (const line of lines) {
      if (!line.trim()) continue
      try {
        record(JSON.parse(line))
      } catch {
        /* Not a JSON-RPC frame. */
      }
    }
  }
}

export function recordJsonRpcTransport(transport: JsonRpcTransport, recorder: TranscriptRecorder): JsonRpcTransport {
  const inbound = lineRecorder(frame => recorder.record('in', frame))
  const outbound = lineRecorder(frame => recorder.record('out', frame))
  return {
    input: transport.input.pipe(
      Stream.tap(bytes => Effect.sync(() => inbound(bytes))),
      Stream.onEnd(Effect.sync(() => recorder.record('in', null, 'eof'))),
    ),
    write: bytes => Effect.sync(() => outbound(bytes)).pipe(Effect.andThen(transport.write(bytes))),
    close: deadlineMs => transport.close(deadlineMs).pipe(Effect.ensuring(Effect.sync(recorder.close))),
  }
}

export const recordedTransport = (
  transport: JsonRpcTransport,
  files: TranscriptFiles,
  driver: string,
): Effect.Effect<JsonRpcTransport, never, Scope.Scope> =>
  Effect.acquireRelease(
    Effect.sync(() => files.open(driver)),
    recorder => Effect.sync(recorder.close),
  ).pipe(Effect.map(recorder => recordJsonRpcTransport(transport, recorder)))

export function recordClaudeSdk(sdk: ClaudeAgentSdk, files: TranscriptFiles): ClaudeAgentSdk {
  return {
    query: params => {
      const recorder = files.open('claude')
      const prompt =
        typeof params.prompt === 'string'
          ? params.prompt
          : recordPrompt(params.prompt, message => recorder.record('out', message))
      const canUseTool = params.options?.canUseTool
      const options = params.options && {
        ...params.options,
        ...(canUseTool ? { canUseTool: recordCanUseTool(canUseTool, recorder) } : {}),
      }
      const query = sdk.query({ prompt, ...(options ? { options } : {}) })
      return recordQuery(query, recorder)
    },
  }
}

function recordPrompt(
  prompt: AsyncIterable<SDKUserMessage>,
  record: (message: SDKUserMessage) => void,
): AsyncIterable<SDKUserMessage> {
  return {
    [Symbol.asyncIterator]: () => {
      const iterator = prompt[Symbol.asyncIterator]()
      return {
        next: async () => {
          const next = await iterator.next()
          if (!next.done) record(next.value)
          return next
        },
      }
    },
  }
}

function recordCanUseTool(canUseTool: CanUseTool, recorder: TranscriptRecorder): CanUseTool {
  return async (toolName, input, options) => {
    const recorded: Record<string, unknown> = { ...options }
    delete recorded.signal
    recorder.record('in', { toolName, input, options: recorded }, 'canUseTool')
    const result = await canUseTool(toolName, input, options)
    recorder.record('out', result, 'canUseTool')
    return result
  }
}

function recordQuery(query: Query, recorder: TranscriptRecorder): Query {
  return new Proxy(query, {
    get(target, property, receiver) {
      if (property === 'next')
        return async (...args: []) => {
          const next = await target.next(...args)
          if (next.done) {
            recorder.record('in', null, 'end')
            recorder.close()
          } else recorder.record('in', next.value)
          return next
        }
      if (property === 'interrupt')
        return () => {
          recorder.record('out', { subtype: 'interrupt' }, 'control')
          return target.interrupt()
        }
      if (property === 'setPermissionMode')
        return (mode: Parameters<Query['setPermissionMode']>[0]) => {
          recorder.record('out', { subtype: 'set_permission_mode', mode }, 'control')
          return target.setPermissionMode(mode)
        }
      if (property === 'close')
        return () => {
          recorder.close()
          target.close()
        }
      const value: unknown = Reflect.get(target, property, receiver)
      return typeof value === 'function' ? value.bind(target) : value
    },
  })
}
