import { RegistryContext, useAtomSet, useAtomValue } from '@effect/atom-react'
import { TerminalRpcError } from '@watchtower/shared/rpc/terminal'
import { type DraftTerminalTarget, terminalOwnerKey } from '@watchtower/shared/schemas/terminal'
import type { TaskId, WorkspaceCheckoutId } from '@watchtower/shared/schemas/workspace'
import * as Schema from 'effect/Schema'
import { useContext, useEffect } from 'react'

import { adoptDraftTerminalsAtom } from './terminal-atoms.js'
import { hydrateTerminalLayouts, ownerTerminalIds, terminalLayoutsAtom } from './terminal-layout-atoms.js'
import {
  hydrateRetainedTerminalOwners,
  retainDraftTerminalOwnerAtom,
  retainedTerminalOwnersAtom,
} from './terminal-owner-atoms.js'
import { browserTerminalStorage, transferTerminalDrawerState } from './terminal-storage.js'

const isTerminalRpcError = Schema.is(TerminalRpcError)

export function useRetainedTaskTerminalTarget(taskId: TaskId): DraftTerminalTarget | undefined {
  const registry = useContext(RegistryContext)
  const owners = useAtomValue(retainedTerminalOwnersAtom)
  useEffect(() => {
    hydrateRetainedTerminalOwners(registry)
    hydrateTerminalLayouts(registry)
  }, [registry])
  return owners[taskId]
}

/** After a checkout change, the original shells stay under their original draft owner. */
export function useTerminalAdoption() {
  const registry = useContext(RegistryContext)
  const adopt = useAtomSet(adoptDraftTerminalsAtom, { mode: 'promise' })
  return {
    drawerState: (draft: DraftTerminalTarget) => registry.get(terminalLayoutsAtom)[terminalOwnerKey(draft)],
    adopt: async (draft: DraftTerminalTarget, taskId: TaskId, checkoutId?: WorkspaceCheckoutId): Promise<boolean> => {
      hydrateTerminalLayouts(registry)
      if (ownerTerminalIds(registry.get(terminalLayoutsAtom), terminalOwnerKey(draft)).length === 0) return true
      try {
        await adopt({ draft, taskId, ...(checkoutId ? { checkoutId } : {}) })
        hydrateTerminalLayouts(registry)
        registry.set(
          terminalLayoutsAtom,
          transferTerminalDrawerState(
            browserTerminalStorage(),
            terminalOwnerKey(draft),
            taskId,
            registry.get(terminalLayoutsAtom),
          ),
        )
        return true
      } catch (error) {
        if (!isTerminalRpcError(error) || error.code !== 'conflict') throw error
        registry.set(retainDraftTerminalOwnerAtom, { taskId, draft })
        return false
      }
    },
  }
}
