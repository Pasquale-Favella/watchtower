import * as Schema from 'effect/Schema'

export class ExecutionServiceError extends Schema.TaggedError<ExecutionServiceError>()('ExecutionServiceError', {
  reason: Schema.Literals([
    'invalid-options',
    'service-stopped',
    'background-failure',
    'unsupported-access-mode',
    'access-not-applied',
    'scratch-inside-git',
  ]),
  message: Schema.String,
  cause: Schema.optional(Schema.Defect()),
  /** Every stopAll failure distinguishes native cleanup from durable settlement. */
  nativeCleanup: Schema.optional(Schema.Literals(['confirmed', 'unconfirmed'])),
}) {}
