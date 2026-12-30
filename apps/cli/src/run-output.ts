import type { TaskId } from '@watchtower/shared/schemas/workspace'
import * as Effect from 'effect/Effect'
import * as Stdio from 'effect/Stdio'
import * as Stream from 'effect/Stream'

import { displayId } from './chats.js'
import { plainText } from './plain-text.js'
import { requestSummary } from './requests.js'
import type { RunUpdate } from './run-events.js'

export type OutputFormat = 'text' | 'json'

const write = (target: 'stdout' | 'stderr', text: string) =>
  Effect.flatMap(Stdio.Stdio, stdio => Stream.run(Stream.make(text), stdio[target]({ endOnDone: false })))

export const printLine = (text: string) => write('stdout', `${text}\n`)
/** Kept off stdout, so a pipe receives only the agent's answer. */
export const printActivity = (text: string) => write('stderr', `${text}\n`)
export const printJson = (value: unknown) => printLine(JSON.stringify(value))

/** Separates the agent's messages, which arrive as unmarked fragments. */
export const makeRunPrinter = (format: OutputFormat, chatId: TaskId) => {
  let lastItem: string | null | undefined
  let midLine = false
  const finishLine = Effect.suspend(() => {
    if (!midLine) return Effect.void
    midLine = false
    return write('stdout', '\n')
  })
  const printText = (update: RunUpdate) =>
    Effect.gen(function* () {
      switch (update._tag) {
        case 'Text': {
          if (lastItem !== undefined && lastItem !== update.itemId) yield* finishLine
          lastItem = update.itemId
          const text = plainText(update.text)
          if (text.length === 0) return
          midLine = !text.endsWith('\n')
          return yield* write('stdout', text)
        }
        case 'Tool':
          yield* finishLine
          return yield* printActivity(plainText(`· ${update.name}${update.detail ? `  ${update.detail}` : ''}`))
        case 'Notice':
          yield* finishLine
          return yield* printActivity(plainText(`· ${update.message}`))
        case 'Request':
          yield* finishLine
          return yield* printActivity(plainText(`? ${requestSummary(update.request)}`))
        case 'RequestResolved':
          return
        case 'Ended':
          yield* finishLine
          if (update.outcome !== 'completed')
            yield* printActivity(plainText(update.message ?? 'The agent was stopped.'))
      }
    })
  return (update: RunUpdate) => (format === 'json' ? printJson({ chat: chatId, ...update }) : printText(update))
}

export const printHint = (format: OutputFormat, chatId: TaskId, hint: (id: string) => string) =>
  format === 'json' ? Effect.void : printActivity(hint(displayId(chatId)))
