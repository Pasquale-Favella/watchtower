import type { AgentSessionContext } from '@watchtower/core/ports/agent-driver'
import type { AgentDriverEvent } from '@watchtower/shared/schemas/execution'
import { describe, expect, it } from '@watchtower/test-support/effect'
import { loadTranscript } from '@watchtower/test-support/replay/transcript'
import * as Effect from 'effect/Effect'
import * as Exit from 'effect/Exit'
import * as Fiber from 'effect/Fiber'
import * as Stream from 'effect/Stream'

import { codexAgentDriverFromTransport } from '../src/agent-harnesses/drivers/codex/driver.js'
import { makeJsonRpcReplay } from './support/replay/json-rpc.js'

const context: AgentSessionContext = {
  sessionId: 'session-1' as AgentSessionContext['sessionId'],
  projectId: 'project-1' as AgentSessionContext['projectId'],
  taskId: 'task-1' as AgentSessionContext['taskId'],
  conversationId: 'conversation-1' as AgentSessionContext['conversationId'],
  checkoutId: 'checkout-1' as AgentSessionContext['checkoutId'],
  workspacePath: 'C:\\workspace',
  generation: 4,
}

const THREAD = '019a3c5e-7f21-7b40-9d1e-5c2a8f6e0b13'
const TURN = 'turn_7c1e'
const runId = 'run-replay' as NonNullable<AgentSessionContext['runId']>
const turn = (content: string) => ({ runId, messages: [{ role: 'user' as const, content }], attachmentIds: [] })

const replayedSession = Effect.fnUntraced(function* (transcriptPath: string) {
  const replay = yield* makeJsonRpcReplay(yield* loadTranscript(transcriptPath))
  const connection = yield* replay.guard(
    codexAgentDriverFromTransport({ connectionId: 'codex-replay' }, replay.transport),
  )
  const session = yield* replay.guard(connection.openSession(context))
  return { replay, session }
})

describe('Codex driver transcript replay', () => {
  it.effect('streams reasoning, text and a command, and relays an approved command request', () =>
    Effect.gen(function* () {
      const { replay, session } = yield* replayedSession('codex/prompt-tool-approval.ndjson')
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
      expect(session.accessReport).toEqual({ status: 'confirmed' })
      expect(accepted).toEqual({ nativeTurnId: TURN, nativeSessionId: THREAD, generation: 4 })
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
        'turnCompleted',
      ])
      expect(events).toContainEqual(
        expect.objectContaining({
          kind: 'requestPending',
          request: expect.objectContaining({
            requestId: `${THREAD}:0`,
            nativeRequestId: '0',
            toolCallId: 'call_1',
            prompt: 'Run the project test suite',
          }),
        }),
      )
      expect(events).toContainEqual({
        kind: 'toolCompleted',
        toolCallId: 'call_1',
        name: 'commandExecution',
        category: 'command',
        command: 'npm test',
        cwd: 'C:\\workspace',
        exitCode: 1,
        output: 'Tests: 41 passed, 1 failed\n',
        error: 'Tool execution failed.',
      })
      expect(events.at(-1)).toEqual({ kind: 'turnCompleted', nativeTurnId: TURN })
    }),
  )

  it.effect('reports an interrupted turn when the user cancels mid-run', () =>
    Effect.gen(function* () {
      const { replay, session } = yield* replayedSession('codex/cancel-mid-run.ndjson')
      const collecting = yield* Effect.forkScoped(
        session.events(runId).pipe(
          Stream.tap(event => (event.kind === 'toolStarted' ? Effect.asVoid(session.interrupt(runId)) : Effect.void)),
          Stream.runCollect,
        ),
      )
      yield* replay.guard(session.submit(turn('Refactor the parser module.')))
      const events = yield* replay.guard(Fiber.join(collecting))
      yield* replay.awaitComplete
      expect(events).toEqual([
        { kind: 'turnStarted', nativeTurnId: TURN },
        { kind: 'textDelta', text: 'Reading the parser first.', itemId: 'msg_1' },
        {
          kind: 'toolStarted',
          toolCallId: 'call_2',
          name: 'commandExecution',
          category: 'command',
          command: 'cat src/parser.ts',
          cwd: 'C:\\workspace',
        },
        { kind: 'turnInterrupted', nativeTurnId: TURN },
      ])
    }),
  )

  it.effect('reports a failed turn when Codex fails the turn', () =>
    Effect.gen(function* () {
      const { replay, session } = yield* replayedSession('codex/turn-error.ndjson')
      const events: AgentDriverEvent[] = []
      const collecting = yield* Effect.forkScoped(
        Effect.exit(session.events(runId).pipe(Stream.runForEach(event => Effect.sync(() => events.push(event))))),
      )
      yield* replay.guard(session.submit(turn('Summarise the open pull requests.')))
      const exit = yield* replay.guard(Fiber.join(collecting))
      yield* replay.awaitComplete
      expect(Exit.isSuccess(exit)).toBe(true)
      expect(events).toEqual([
        { kind: 'turnStarted', nativeTurnId: TURN },
        { kind: 'textDelta', text: 'Let me look', itemId: 'msg_1' },
        { kind: 'turnFailed', nativeTurnId: TURN, message: 'Codex reported that the turn failed.' },
      ])
    }),
  )
})
