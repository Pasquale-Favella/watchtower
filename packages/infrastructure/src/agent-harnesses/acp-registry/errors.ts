import * as Schema from 'effect/Schema'

/** `detail` is a diagnostic for logs: never subprocess output, HTTP bodies or secrets. */
export class AcpRegistryError extends Schema.TaggedError<AcpRegistryError>()('AcpRegistryError', {
  reason: Schema.Literals([
    'fetch-failed',
    'invalid-index',
    'not-found',
    'unsupported-distribution',
    'runner-unavailable',
    'download-failed',
    'integrity-failed',
    'unsafe-archive',
    'install-failed',
    'busy',
    'in-use',
    'uninstall-failed',
  ]),
  detail: Schema.String,
}) {}

export type AcpRegistryErrorReason = AcpRegistryError['reason']
