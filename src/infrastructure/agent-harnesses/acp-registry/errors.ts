import * as Schema from 'effect/Schema'

/**
 * Internal failure of the ACP Registry service. `detail` is a short diagnostic for logs: it never carries
 * subprocess output, HTTP bodies or secrets, and it never crosses RPC (handlers map `reason` to a fixed message).
 */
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
