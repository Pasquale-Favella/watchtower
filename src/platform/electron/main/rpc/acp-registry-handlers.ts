import * as Effect from 'effect/Effect'

import { AcpRegistryRpcError, AcpRegistryRpcGroup, acpRegistryRpcMessages } from '@/shared/rpc/acp-registry.js'

const unavailable = () =>
  Effect.fail(new AcpRegistryRpcError({ code: 'unavailable', message: acpRegistryRpcMessages.unavailable }))

/** Placeholder until the ACP Registry service replaces it (ADR 0049): every call fails with `unavailable`. */
export function acpRegistryHandlers() {
  return AcpRegistryRpcGroup.toLayer({
    'acpRegistry:search': unavailable,
    'acpRegistry:prepare': unavailable,
    'acpRegistry:uninstall': unavailable,
  })
}
