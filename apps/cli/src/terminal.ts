import * as Effect from 'effect/Effect'
import * as Stdio from 'effect/Stdio'
import * as Stream from 'effect/Stream'

export const write = (target: 'stdout' | 'stderr', text: string) =>
  Effect.flatMap(Stdio.Stdio, stdio => Stream.run(Stream.make(text), stdio[target]({ endOnDone: false })))

export const printLine = (text: string) => write('stdout', `${text}\n`)
/** Kept off stdout, so a pipe receives only the agent's answer. */
export const printActivity = (text: string) => write('stderr', `${text}\n`)
export const printJson = (value: unknown) => printLine(JSON.stringify(value))
