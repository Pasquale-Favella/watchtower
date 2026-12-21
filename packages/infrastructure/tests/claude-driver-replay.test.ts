import { AgentDriver } from '@watchtower/core/ports/agent-driver'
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
import * as Effect from 'effect/Effect'
import * as Exit from 'effect/Exit'
import * as Schema from 'effect/Schema'
import * as Stream from 'effect/Stream'

import { makeClaudeAgentDriver } from '../src/agent-harnesses/drivers/claude/driver.js'
import { makeClaudeReplay } from './support/replay/claude-sdk.js'

const context = {
  sessionId: Schema.decodeUnknownSync(agentSessionIdSchema)('managed-session'),
  projectId: Schema.decodeUnknownSync(projectIdSchema)('project'),
  taskId: Schema.decodeUnknownSync(taskIdSchema)('task'),
  conversationId: Schema.decodeUnknownSync(conversationIdSchema)('conversation'),
  checkoutId: Schema.decodeUnknownSync(workspaceCheckoutIdSchema)('checkout'),
  workspacePath: 'C:\\work\\repo',
  generation: 2,
} as const

const runId = Schema.decodeUnknownSync(agentRunIdSchema)('run-replay')
const turn = (content: string) => ({ runId, messages: [{ role: 'user' as const, content }], attachmentIds: [] })

/** Opens one Claude session on a replayed SDK query. Ids are deterministic: the native session, then each request. */
const replayedSession = Effect.fnUntraced(function* (transcriptPath: string) {
  const replay = yield* makeClaudeReplay(yield* loadTranscript(transcriptPath))
  const ids = ['live-session-1', 'claude-request-1', 'claude-request-2']
  const layer = makeClaudeAgentDriver({
    sdk: replay.sdk,
    apiKey: () => undefined,
    executablePath: () => undefined,
    makeId: () => ids.shift() ?? 'claude-id-exhausted',
  })
  const driver = yield* Effect.provide(
    Effect.gen(function* () {
      return yield* AgentDriver
    }),
    layer,
  )
  const connection = yield* replay.guard(driver.connect({ connectionId: 'claude-replay' }))
  const session = yield* replay.guard(connection.openSession(context))
  return { replay, session }
})

describe('Claude driver transcript replay', () => {
  it.effect('streams reasoning, text and a tool call, and relays an approved permission request', () =>
    Effect.gen(function* () {
      const { replay, session } = yield* replayedSession('claude/prompt-tool-permission.ndjson')
      const accepted = yield* replay.guard(session.submit(turn('Run the tests and summarise failures.')))
      const events = yield* replay.guard(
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
      yield* replay.awaitComplete
      expect(accepted).toEqual({ nativeSessionId: 'live-session-1', generation: 2 })
      expect(events.map(event => event.kind)).toEqual([
        'turnStarted',
        'reasoningDelta',
        'textDelta',
        'textDelta',
        'toolStarted',
        'toolUpdated',
        'toolUpdated',
        'toolUpdated',
        'requestPending',
        'requestResolved',
        'toolUpdated',
        'toolCompleted',
        'textDelta',
        'usageReported',
        'turnCompleted',
      ])
      expect(events).toContainEqual({
        kind: 'textDelta',
        text: 'Running the test suite',
        itemId: 'msg_01A:1',
      })
      expect(events).toContainEqual(
        expect.objectContaining({
          kind: 'requestPending',
          request: expect.objectContaining({
            requestId: 'claude-request-1',
            nativeRequestId: 'req_01PERM',
            toolCallId: 'toolu_01Bash',
            prompt: 'Claude wants to run npm test',
          }),
        }),
      )
      expect(events).toContainEqual({
        kind: 'toolUpdated',
        toolCallId: 'toolu_01Bash',
        output: 'Tests: 41 passed, 1 failed',
        append: false,
      })
      expect(events.slice(-2)).toEqual([
        { kind: 'usageReported', semantics: 'final', scope: 'run', inputTokens: 1840, outputTokens: 212 },
        { kind: 'turnCompleted' },
      ])
    }),
  )

  it.effect('reports an interrupted turn when the user cancels mid-run', () =>
    Effect.gen(function* () {
      const { replay, session } = yield* replayedSession('claude/cancel-mid-run.ndjson')
      yield* replay.guard(session.submit(turn('Refactor the parser module.')))
      const events = yield* replay.guard(
        session.events(runId).pipe(
          Stream.tap(event => (event.kind === 'toolStarted' ? Effect.asVoid(session.interrupt(runId)) : Effect.void)),
          Stream.runCollect,
        ),
      )
      yield* replay.awaitComplete
      expect(events).toEqual([
        { kind: 'turnStarted' },
        { kind: 'textDelta', text: 'Reading the parser first.', itemId: 'msg_02A:0' },
        { kind: 'toolStarted', toolCallId: 'toolu_02Read', name: 'Read', category: 'fileRead', input: '' },
        { kind: 'usageReported', semantics: 'final', scope: 'run', inputTokens: 950, outputTokens: 31 },
        { kind: 'turnInterrupted' },
      ])
    }),
  )

  it.effect('reports a failed turn when the SDK result is an execution error', () =>
    Effect.gen(function* () {
      const { replay, session } = yield* replayedSession('claude/turn-error.ndjson')
      yield* replay.guard(session.submit(turn('Summarise the open pull requests.')))
      const events: AgentDriverEvent[] = []
      const exit = yield* replay.guard(
        Effect.exit(session.events(runId).pipe(Stream.runForEach(e => Effect.sync(() => events.push(e))))),
      )
      yield* replay.awaitComplete
      expect(Exit.isSuccess(exit)).toBe(true)
      expect(events).toEqual([
        { kind: 'turnStarted' },
        { kind: 'textDelta', text: 'Let me look', itemId: 'msg_03A:0' },
        { kind: 'usageReported', semantics: 'final', scope: 'run', inputTokens: 410, outputTokens: 3 },
        { kind: 'turnFailed', message: 'Claude Agent SDK turn failed.' },
      ])
    }),
  )
})
