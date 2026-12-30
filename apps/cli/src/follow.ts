import type { AgentRunId, TaskId } from '@watchtower/shared/schemas/workspace'
import * as Effect from 'effect/Effect'
import * as Stdio from 'effect/Stdio'
import * as Stream from 'effect/Stream'

import { displayId } from './chats.js'
import { commandName } from './command-name.js'
import { CliFailure } from './failure.js'
import { askDecision, respond } from './requests.js'
import { followRun, type RunUpdate } from './run-events.js'
import { makeRunPrinter, type OutputFormat, printActivity, printHint } from './run-output.js'

export interface FollowOptions {
  readonly chatId: TaskId
  readonly runId: AgentRunId
  readonly afterSequence: number
  readonly format: OutputFormat
  /** Requests nobody can answer any more, met again when following from the start. */
  readonly settled: ReadonlySet<string>
}

const waitsForYou = (command: string, chatId: TaskId) =>
  new CliFailure({
    message: `The agent is waiting for you. Answer with "${command} watch ${displayId(chatId)}", or allow it with "${command} approve ${displayId(chatId)}".`,
    exit: 'needsInput',
  })

/**
 * Prints a Run until it ends. At a terminal it asks for the decisions the agent needs; elsewhere it stops there, since
 * nobody could answer. The Run itself goes on when this is interrupted.
 */
export const follow = Effect.fn('Follow.run')(function* (options: FollowOptions) {
  const stdio = yield* Stdio.Stdio
  const command = yield* commandName
  const interactive = options.format === 'text' && (yield* stdio.stdinIsTerminal) && (yield* stdio.stdoutIsTerminal)
  const print = makeRunPrinter(options.format, options.chatId)

  const handle = Effect.fnUntraced(function* (update: RunUpdate) {
    if (update._tag === 'Request' && options.settled.has(update.request.requestId)) return
    if (update._tag !== 'Request' || !interactive) yield* print(update)
    if (update._tag === 'Request') {
      if (!interactive) return yield* waitsForYou(command, options.chatId)
      const decision = yield* askDecision(update.request)
      yield* respond(update.request, decision).pipe(
        Effect.catchTag('WorkspaceRpcError', () => printActivity('This request was already answered elsewhere.')),
      )
    }
    if (update._tag === 'Ended' && update.outcome !== 'completed')
      return yield* CliFailure.failed(
        update.outcome === 'interrupted' ? 'The agent did not finish.' : 'The agent ended with an error.',
      )
  })

  const stillRunning = printHint(
    options.format,
    options.chatId,
    id => `\nStill running. Follow it with "${command} watch ${id}".`,
  ).pipe(Effect.ignore)

  yield* followRun(options.runId, options.afterSequence).pipe(
    Stream.runForEach(handle),
    // Ctrl+C reaches an open prompt as this error, not as an interruption.
    Effect.tapErrorTag('QuitError', () => stillRunning),
    Effect.onInterrupt(() => stillRunning),
  )
})
