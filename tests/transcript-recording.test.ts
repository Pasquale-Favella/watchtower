import type { Query, SDKMessage, SDKUserMessage } from '@anthropic-ai/claude-agent-sdk'
import * as Effect from 'effect/Effect'
import * as Stream from 'effect/Stream'

import type { ClaudeAgentSdk } from '../src/infrastructure/agent-harnesses/drivers/claude/driver.js'
import type { JsonRpcTransport } from '../src/infrastructure/agent-harnesses/drivers/json-rpc.js'
import {
  makeTranscriptRecorder,
  recordClaudeSdk,
  recordJsonRpcTransport,
  scrubTranscriptFrame,
  type TranscriptFiles,
  transcriptFilesFromConfig,
} from '../src/infrastructure/agent-harnesses/drivers/transcript-recording.js'
import { AppConfig } from '../src/infrastructure/config/app-config.js'
import { describe, expect, it } from './support/effect.js'
import { parseTranscript } from './support/replay/transcript.js'

const encode = (text: string) => new TextEncoder().encode(text)

/** A recorder writing into memory, with a clock that advances 5 ms per frame. */
function memoryRecorder() {
  const lines: string[] = []
  let time = 0
  let ended = false
  const recorder = makeTranscriptRecorder(
    { write: line => lines.push(line), end: () => (ended = true) },
    () => (time += 5),
    { secrets: ['very-secret-value'], home: 'C:\\Users\\someone' },
  )
  return { recorder, lines, ended: () => ended }
}

describe('transcript scrubbing', () => {
  it('removes credentials, known secrets and the home directory', () => {
    expect(
      scrubTranscriptFrame(
        {
          headers: { Authorization: 'Bearer abc.def', 'x-api-key': 'k' },
          params: {
            cwd: 'C:\\Users\\someone\\repo',
            note: 'key sk-abcdefghijklmnopqrstuvwx and very-secret-value',
            mcp: 'Bearer 0123456789',
            usage: { input_tokens: 3 },
          },
        },
        { secrets: ['very-secret-value'], home: 'C:\\Users\\someone' },
      ),
    ).toEqual({
      headers: { Authorization: '[redacted]', 'x-api-key': '[redacted]' },
      params: {
        cwd: '~\\repo',
        note: 'key [redacted] and [redacted]',
        mcp: 'Bearer [redacted]',
        usage: { input_tokens: 3 },
      },
    })
  })
})

describe('transcript recording', () => {
  it.effect('records a JSON-RPC transport in the replay format', () =>
    Effect.gen(function* () {
      const memory = memoryRecorder()
      const written: Uint8Array[] = []
      const transport: JsonRpcTransport = {
        input: Stream.make(encode('{"jsonrpc":"2.0","id":1,"res'), encode('ult":{}}\nnot json\n')),
        write: bytes => Effect.sync(() => void written.push(bytes)),
        close: () => Effect.void,
      }
      const recorded = recordJsonRpcTransport(transport, memory.recorder)
      yield* recorded.write(encode('{"jsonrpc":"2.0","id":1,"method":"initialize","params":{"token":"t"}}\n'))
      yield* Stream.runDrain(recorded.input)
      yield* recorded.close()

      expect(written).toHaveLength(1)
      expect(memory.ended()).toBe(true)
      const transcript = yield* parseTranscript('recorded', memory.lines.join(''))
      expect(
        transcript.lines.map(line => {
          const { source, ...recorded } = line
          expect(source).toBeGreaterThan(0)
          return recorded
        }),
      ).toEqual([
        { dir: 'out', frame: { jsonrpc: '2.0', id: 1, method: 'initialize', params: { token: '[redacted]' } } },
        { dir: 'in', frame: { jsonrpc: '2.0', id: 1, result: {} }, delayMs: 5 },
        { dir: 'in', channel: 'eof', frame: null, delayMs: 5 },
      ])
    }),
  )

  it.effect('records one Claude query: messages, prompt, canUseTool and control calls', () =>
    Effect.gen(function* () {
      const memory = memoryRecorder()
      const files: TranscriptFiles = { open: () => memory.recorder }
      const message = { type: 'system', subtype: 'init', session_id: 's' } as unknown as SDKMessage
      const fake: ClaudeAgentSdk = {
        query: params => {
          let sent = false
          const query = {
            next: async () => {
              if (sent) return { done: true, value: undefined }
              sent = true
              if (typeof params.prompt !== 'string') await params.prompt[Symbol.asyncIterator]().next()
              await params.options?.canUseTool?.('Bash', { command: 'ls' }, {
                signal: new AbortController().signal,
                toolUseID: 't',
              } as Parameters<NonNullable<NonNullable<typeof params.options>['canUseTool']>>[2])
              return { done: false, value: message }
            },
            interrupt: async () => undefined,
            setPermissionMode: async () => undefined,
            close: () => undefined,
          }
          return query as unknown as Query
        },
      }
      const prompt: AsyncIterable<SDKUserMessage> = {
        [Symbol.asyncIterator]: () => ({
          next: async () => ({
            done: false,
            value: { type: 'user', message: { role: 'user', content: 'hi' }, parent_tool_use_id: null },
          }),
        }),
      }
      const query = recordClaudeSdk(fake, files).query({
        prompt,
        options: { canUseTool: async () => ({ behavior: 'deny', message: 'no' }) },
      })
      yield* Effect.promise(() => query.setPermissionMode('default'))
      yield* Effect.promise(() => query.next())
      yield* Effect.promise(() => query.next())

      const transcript = yield* parseTranscript('claude', memory.lines.join(''))
      expect(transcript.lines.map(line => [line.dir, line.channel ?? 'message'])).toEqual([
        ['out', 'control'],
        ['out', 'message'],
        ['in', 'canUseTool'],
        ['out', 'canUseTool'],
        ['in', 'message'],
        ['in', 'end'],
      ])
      expect(transcript.lines[2]?.frame).toEqual({
        toolName: 'Bash',
        input: { command: 'ls' },
        options: { toolUseID: 't' },
      })
      expect(memory.ended()).toBe(true)
    }),
  )

  it.effect('records nothing by default', () =>
    Effect.gen(function* () {
      expect(yield* transcriptFilesFromConfig).toBeUndefined()
      const unset = yield* transcriptFilesFromConfig.pipe(
        Effect.provide(
          AppConfig.layerWithValues({
            paths: {} as AppConfig['Service']['paths'],
            secrets: { vercelGatewayApiKey: null },
            features: { pricingCacheTtlMs: 0 },
          }),
        ),
      )
      expect(unset).toBeUndefined()
    }),
  )
})
