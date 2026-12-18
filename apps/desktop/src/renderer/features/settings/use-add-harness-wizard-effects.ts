import type { AcpRegistryAgent } from '@watchtower/shared/schemas/acp-registry'
import { useCallback, useEffect, useRef } from 'react'

import { isConfiguredRegistryAgent } from './harness-add-dialog-logic'

type ConfiguredInstances = Parameters<typeof isConfiguredRegistryAgent>[0]

/**
 * A registry agent is downloaded when it is chosen, before any instance runs it. One that ends up unused (the wizard
 * closes, or another choice replaces it) has its files removed again. Main refuses to remove an agent an instance
 * still runs, so a stale answer here is harmless and a refusal is not worth reporting.
 * Returns `releaseAgent` for handlers that replace the chosen agent; the wizard's unmount releases the last unused one.
 */
export function useReleaseUnusedAcpAgent(
  uninstallAgent: (input: { readonly agentId: string }) => unknown,
  instances: ConfiguredInstances | null,
  agent: AcpRegistryAgent | null,
  createdId: string | null,
): (agentId: string) => void {
  const instancesRef = useRef(instances)
  useEffect(() => {
    instancesRef.current = instances
  })
  const releaseAgent = useCallback(
    (agentId: string) => {
      const current = instancesRef.current
      if (current !== null && isConfiguredRegistryAgent(current, agentId)) return
      void uninstallAgent({ agentId })
    },
    [uninstallAgent],
  )
  const unusedAgentId = useRef<string | null>(null)
  useEffect(() => {
    unusedAgentId.current = createdId === null && agent !== null ? agent.id : null
  })
  useEffect(
    () => () => {
      if (unusedAgentId.current !== null) releaseAgent(unusedAgentId.current)
    },
    [releaseAgent],
  )
  return releaseAgent
}
