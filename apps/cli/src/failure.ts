import * as Runtime from 'effect/Runtime'
import * as Schema from 'effect/Schema'

/** Scripts branch on these. */
export const EXIT_CODES = { failed: 1, needsInput: 3, notRunning: 4 } as const

/** A failure whose message is already written for the person at the terminal. */
export class CliFailure extends Schema.TaggedError<CliFailure>()('CliFailure', {
  message: Schema.String,
  exit: Schema.Literals(['failed', 'needsInput', 'notRunning']),
}) {
  override readonly [Runtime.errorReported] = false

  override get [Runtime.errorExitCode](): number {
    return EXIT_CODES[this.exit]
  }

  static failed(message: string): CliFailure {
    return new CliFailure({ message, exit: 'failed' })
  }
}
