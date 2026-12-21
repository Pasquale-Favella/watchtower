import { ProtocolError } from '@watchtower/core/ports/agent-driver'
import type { AgentDriverEvent } from '@watchtower/shared/schemas/execution'
import {
  agentRunIdSchema,
  agentSessionIdSchema,
  conversationIdSchema,
  projectIdSchema,
  taskIdSchema,
  workspaceCheckoutIdSchema,
} from '@watchtower/shared/schemas/workspace'
import { describe, expect, it } from '@watchtower/test-support/effect'
import { loadTranscript } from '@watchtower/test-support/replay/transcript'
import * as Cause from 'effect/Cause'
import * as Effect from 'effect/Effect'
import * as Exit from 'effect/Exit'
import * as Fiber from 'effect/Fiber'
import * as Schema from 'effect/Schema'
import * as Stream from 'effect/Stream'

import { makeAcpDriver } from '../src/agent-harnesses/drivers/acp/driver.js'
import { makeJsonRpcReplay } from './support/replay/json-rpc.js'

const context = {
  sessionId: Schema.decodeUnknownSync(agentSessionIdSchema)('managed-session'),
  projectId: Schema.decodeUnknownSync(projectIdSchema)('project-1'),
  taskId: Schema.decodeUnknownSync(taskIdSchema)('task-1'),
  conversationId: Schema.decodeUnknownSync(conversationIdSchema)('conversation-1'),
  checkoutId: Schema.decodeUnknownSync(workspaceCheckoutIdSchema)('checkout-1'),
  workspacePath: 'C:/workspace/project',
  generation: 3,
} as const

const runId = Schema.decodeUnknownSync(agentRunIdSchema)('run-replay')
const turn = (content: string) => ({ runId, messages: [{ role: 'user' as const, content }], attachmentIds: [] })

/** Connects the ACP driver to a replayed agent and opens one session on it. */
const replayedSession = Effect.fnUntraced(function* (transcriptPath: string) {
  const replay = yield* makeJsonRpcReplay(yield* loadTranscript(transcriptPath))
  const driver = makeAcpDriver({ clientVersion: 'test', transportFactory: () => Effect.succeed(replay.transport) })
  const connection = yield* replay.guard(driver.connect({ connectionId: 'acp-replay' }))
  const session = yield* replay.guard(connection.openSession(context))
  return { replay, session }
})

describe('ACP driver transcript replay', () => {
  it.effect('streams text, reasoning and a tool call, and relays an approved permission request', () =>
    Effect.gen(function* () {
      const { replay, session } = yield* replayedSession('acp/prompt-tool-permission.ndjson')
      const collecting = yield* Effect.forkScoped(
        session.events(runId).pipe(
          Stream.tap(event =>
            event.kind === 'requestPending'
              ? Effect.asVoid(
                  session.respond(runId, event.request.requestId, event.request.generation, {
                    kind: 'approve',
                    optionId: 'allow-once',
                  }),
                )
              : Effect.void,
          ),
          Stream.runCollect,
        ),
      )
      const accepted = yield* replay.guard(session.submit(turn('Run the tests and summarise failures.')))
      const events = yield* replay.guard(Fiber.join(collecting))
      yield* replay.awaitComplete

      expect(accepted).toEqual({ nativeSessionId: 'sess_01JDREPLAY7F3A', generation: 3 })
      expect(events.map(event => event.kind)).toEqual([
        'turnStarted',
        'reasoningDelta',
        'textDelta',
        'textDelta',
        'toolStarted',
        'requestPending',
        'requestResolved',
        'toolUpdated',
        'toolCompleted',
        'textDelta',
        'usageReported',
        'turnCompleted',
      ])
      expect(events).toContainEqual({
        kind: 'toolStarted',
        toolCallId: 'call_01',
        name: 'npm test',
        input: '{"command":"npm test"}',
        category: 'command',
        description: 'npm test',
        command: 'npm test',
      })
      expect(events).toContainEqual(
        expect.objectContaining({
          kind: 'requestPending',
          request: expect.objectContaining({ requestId: 'acp-request-1', kind: 'approval', toolCallId: 'call_01' }),
        }),
      )
      expect(events).toContainEqual({
        kind: 'toolCompleted',
        toolCallId: 'call_01',
        exitCode: 1,
        output: '{"exitCode":1,"stdout":"Tests: 41 passed, 1 failed"}\n\nTests: 41 passed, 1 failed',
      })
      expect(events.slice(-2)).toEqual([
        {
          kind: 'usageReported',
          semantics: 'final',
          scope: 'run',
          revision: 'acp-final:1',
          inputTokens: 1840,
          outputTokens: 212,
        },
        { kind: 'turnCompleted' },
      ])
    }),
  )

  it.effect('reports an interrupted turn when the user cancels mid-run', () =>
    Effect.gen(function* () {
      const { replay, session } = yield* replayedSession('acp/cancel-mid-run.ndjson')
      const collecting = yield* Effect.forkScoped(
        session.events(runId).pipe(
          Stream.tap(event => (event.kind === 'toolStarted' ? Effect.asVoid(session.interrupt(runId)) : Effect.void)),
          Stream.runCollect,
        ),
      )
      const submitted = yield* replay.guard(Effect.exit(session.submit(turn('Refactor the parser module.'))))
      const events = yield* replay.guard(Fiber.join(collecting))
      yield* replay.awaitComplete

      expect(Exit.isSuccess(submitted)).toBe(true)
      expect(events).toEqual([
        { kind: 'turnStarted' },
        { kind: 'textDelta', text: 'Reading the parser first.' },
        {
          kind: 'toolStarted',
          toolCallId: 'call_07',
          name: 'Read src/parser.ts',
          input: '{"path":"src/parser.ts"}',
          category: 'fileRead',
          description: 'Read src/parser.ts',
          paths: ['src/parser.ts'],
        },
        { kind: 'toolCompleted', toolCallId: 'call_07', error: 'Tool failed' },
        { kind: 'turnInterrupted' },
      ])
    }),
  )

  it.effect('fails the run stream when the agent fails the prompt request', () =>
    Effect.gen(function* () {
      const { replay, session } = yield* replayedSession('acp/prompt-error.ndjson')
      const events: AgentDriverEvent[] = []
      const collecting = yield* Effect.forkScoped(
        Effect.exit(session.events(runId).pipe(Stream.runForEach(event => Effect.sync(() => events.push(event))))),
      )
      const submitted = yield* replay.guard(Effect.exit(session.submit(turn('Summarise the open pull requests.'))))
      const streamed = yield* Fiber.join(collecting)
      yield* replay.awaitComplete

      const failureOf = (exit: Exit.Exit<unknown, unknown>) =>
        Exit.isFailure(exit) ? Cause.squash(exit.cause) : undefined
      expect(failureOf(submitted)).toBeInstanceOf(ProtocolError)
      expect(failureOf(streamed)).toBeInstanceOf(ProtocolError)
      expect(events).toEqual([{ kind: 'turnStarted' }, { kind: 'textDelta', text: 'Let me look' }])
    }),
  )
})
