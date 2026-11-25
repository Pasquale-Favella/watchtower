import * as Effect from 'effect/Effect'
import * as Layer from 'effect/Layer'

import {
  AcpRegistry,
  type AcpRegistryError,
  type AcpRegistryErrorReason,
} from '@/infrastructure/agent-harnesses/acp-registry/index.js'
import { AcpRegistryRpcError, AcpRegistryRpcGroup, acpRegistryRpcMessages } from '@/shared/rpc/acp-registry.js'

type RpcCode = AcpRegistryRpcError['code']

const rpcCode: Record<AcpRegistryErrorReason, RpcCode> = {
  'fetch-failed': 'fetch-failed',
  'invalid-index': 'invalid-index',
  'not-found': 'not-found',
  'unsupported-distribution': 'unsupported-distribution',
  'runner-unavailable': 'unsupported-distribution',
  'download-failed': 'install-failed',
  'integrity-failed': 'integrity-failed',
  'unsafe-archive': 'install-failed',
  'install-failed': 'install-failed',
  busy: 'busy',
  'in-use': 'in-use',
  'uninstall-failed': 'uninstall-failed',
}

/** Fixed messages for reasons that share an RPC code but need their own wording. */
export const ACP_REGISTRY_HANDLER_MESSAGES = {
  'runner-unavailable': 'This agent needs npm or uv, which Watchtower cannot find on PATH.',
} as const satisfies Partial<Record<AcpRegistryErrorReason, string>>

const rpcError = (reason: AcpRegistryErrorReason) => {
  const code = rpcCode[reason]
  const message = reason === 'runner-unavailable' ? ACP_REGISTRY_HANDLER_MESSAGES[reason] : acpRegistryRpcMessages[code]
  return new AcpRegistryRpcError({ code, message })
}

/** Thin transport over the ACP Registry service (ADR 0049). Raw HTTP and subprocess failures never cross RPC:
 *  every error becomes a fixed message, and defects are logged and reported as `unavailable`. */
export function acpRegistryHandlers() {
  return Layer.unwrap(
    Effect.map(AcpRegistry, registry => {
      const guard = <A, R>(effect: Effect.Effect<A, AcpRegistryError, R>) =>
        effect.pipe(
          Effect.mapError(error => rpcError(error.reason)),
          Effect.catchDefect(defect =>
            Effect.logError('ACP Registry request failed', defect).pipe(
              Effect.andThen(
                Effect.fail(
                  new AcpRegistryRpcError({ code: 'unavailable', message: acpRegistryRpcMessages.unavailable }),
                ),
              ),
            ),
          ),
        )
      return AcpRegistryRpcGroup.toLayer({
        'acpRegistry:search': input => guard(registry.search(input)),
        'acpRegistry:prepare': input => guard(registry.prepare(input)),
        'acpRegistry:uninstall': input => guard(registry.uninstall(input)),
      })
    }),
  )
}
