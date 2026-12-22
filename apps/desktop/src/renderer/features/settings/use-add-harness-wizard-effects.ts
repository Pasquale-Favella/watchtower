import type { AcpRegistryAgent } from '@watchtower/shared/schemas/acp-registry'
import { useCallback, useEffect, useRef } from 'react'

import { isConfiguredRegistryAgent } from './harness-add-dialog-logic'

type ConfiguredInstances = Parameters<typeof isConfiguredRegistryAgent>[0]

/**
 * An agent is downloaded when chosen, before any instance runs it, so an unused one has its files removed. Main refuses
 * to remove one in use, so a stale answer is harmless.
 * Call `releaseAgent` when replacing the chosen agent; unmount releases the last one.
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
