import * as NodeServices from '@effect/platform-node/NodeServices'
import { agentRunIdSchema, taskIdSchema } from '@watchtower/shared/schemas/workspace'
import type { WorkspaceExecutionEvent } from '@watchtower/shared/schemas/workspace-store'
import { describe, expect, it } from '@watchtower/test-support/effect'
import * as Effect from 'effect/Effect'
import * as Exit from 'effect/Exit'
import * as Runtime from 'effect/Runtime'
import * as Schema from 'effect/Schema'
import * as Sink from 'effect/Sink'
import * as Stdio from 'effect/Stdio'
import * as Stream from 'effect/Stream'

import { EXIT_CODES } from '../src/failure.js'
import { follow } from '../src/follow.js'
import { WorkspaceClient } from '../src/workspace-client.js'

const runId = Schema.decodeSync(agentRunIdSchema)('run-1')
const otherRunId = Schema.decodeSync(agentRunIdSchema)('run-2')
const chatId = Schema.decodeSync(taskIdSchema)('task-abcdef0123')

const driverEvent = (sequence: number, event: Record<string, unknown>, run = runId) =>
  ({
    sequence,
    schemaVersion: 1,
    kind: 'driverEvent',
    runId: run,
    taskId: chatId,
    generation: 1,
    createdAt: '2026-01-01T00:00:00.000Z',
    data: { event: { runId: run, generation: 1, ...event } },
  }) as unknown as WorkspaceExecutionEvent

const text = (sequence: number, value: string, run = runId) =>
  driverEvent(sequence, { kind: 'textDelta', text: value }, run)
const request = driverEvent(2, {
  kind: 'requestPending',
  request: { requestId: 'request-1', runId, generation: 1, kind: 'approval', prompt: 'Run the tests', questions: [] },
})
const completed = (sequence: number) => driverEvent(sequence, { kind: 'turnCompleted' })

/** Follows a scripted Run without a terminal, and records both outputs. */
const followed = (
  streams: ReadonlyArray<Stream.Stream<WorkspaceExecutionEvent, unknown>>,
  settled: ReadonlySet<string> = new Set(),
  refused: ReadonlySet<string> = new Set(),
) =>
  Effect.gen(function* () {
    const output = { stdout: '', stderr: '' }
    const cursors: number[] = []
    const record = (target: keyof typeof output) => () =>
      Sink.forEach((chunk: string | Uint8Array) =>
        Effect.sync(() => {
          output[target] += String(chunk)
        }),
      )
    const client = {
      'workspace:events': ({ afterSequence }: { readonly afterSequence: number }) => {
        cursors.push(afterSequence)
        return (streams[cursors.length - 1] ?? Stream.never).pipe(Stream.map(event => ({ page: { events: [event] } })))
      },
    } as unknown as WorkspaceClient['Service']
    const exit = yield* follow({ chatId, runId, afterSequence: 0, format: 'text', settled, refused }).pipe(
      Effect.provideService(WorkspaceClient, client),
      Effect.provide(Stdio.layerTest({ stdout: record('stdout'), stderr: record('stderr') })),
      Effect.provide(NodeServices.layer),
      Effect.exit,
    )
    return { ...output, exit, cursors }
  })

describe('following a Run', () => {
  it.effect("prints only this Run's answer on stdout and ends with it", () =>
    Effect.gen(function* () {
      const result = yield* followed([
        Stream.make(text(1, 'Do'), text(2, 'elsewhere', otherRunId), text(3, 'ne.'), completed(4)),
      ])
      expect(result.stdout).toBe('Done.\n')
      expect(Exit.isSuccess(result.exit)).toBe(true)
    }),
  )

  it.effect('stops with its own exit code when nobody can answer the agent', () =>
    Effect.gen(function* () {
      const { exit, stderr } = yield* followed([Stream.make(text(1, 'Hi'), request)])
      expect(stderr).toContain('Run the tests')
      const failure = yield* Effect.flip(exit)
      expect(Runtime.getErrorExitCode(failure)).toBe(EXIT_CODES.needsInput)
    }),
  )

  it.effect('passes requests that were already answered', () =>
    Effect.gen(function* () {
      const { exit } = yield* followed([Stream.make(request, completed(3))], new Set(['request-1']))
      expect(Exit.isSuccess(exit)).toBe(true)
    }),
  )

  it.effect('says so when an earlier answer did not reach the agent', () =>
    Effect.gen(function* () {
      const { exit } = yield* followed([Stream.make(request)], new Set(), new Set(['request-1']))
      const failure = yield* Effect.flip(exit)
      expect(String(failure.message)).toContain('did not accept the answer')
    }),
  )

  it.effect('reports a server that stops as a lost connection, not as an interruption', () =>
    Effect.gen(function* () {
      for (const stopped of [Stream.fromEffect(Effect.interrupt), Stream.empty]) {
        const { exit, stderr } = yield* followed([Stream.concat(Stream.make(text(1, 'Hi')), stopped)])
        const failure = yield* Effect.flip(exit)
        expect(String(failure.message)).toContain('connection to the server was lost')
        expect(stderr).not.toContain('Still running')
      }
    }),
  )

  it.effect('resumes after the last event when the server drops a slow reader', () =>
    Effect.gen(function* () {
      const overflow = { _tag: 'WorkspaceRpcError', code: 'stream-overflow' }
      const result = yield* followed([
        Stream.concat(Stream.make(text(7, 'One ')), Stream.fail(overflow)),
        Stream.make(text(8, 'two'), completed(9)),
      ])
      expect(result.stdout).toBe('One two\n')
      expect(result.cursors).toEqual([0, 7])
    }),
  )
})
