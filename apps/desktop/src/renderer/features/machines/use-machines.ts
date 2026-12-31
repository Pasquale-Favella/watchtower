import { RegistryContext, useAtomValue } from '@effect/atom-react'
import { useContext, useEffect } from 'react'

import { pinWindowAtom } from '@/renderer/platform/hooks/use-remote-query.js'
import { openChatAfterReload, storeWindowMachine } from '@/renderer/platform/lib/window-machine.js'

import {
  addMachineCommand,
  type MachineCommandResult,
  machinesAtom,
  machinesSubscriptionAtom,
  moveWindowCommand,
  removeMachineCommand,
  retryMachineCommand,
  windowMachineAtom,
} from './machines-atoms.js'

export function useMachines() {
  const registry = useContext(RegistryContext)
  useEffect(() => {
    pinWindowAtom(registry, machinesSubscriptionAtom)
  }, [registry])
  return {
    machines: useAtomValue(machinesAtom),
    /** Null is this computer. */
    current: useAtomValue(windowMachineAtom),
    adding: useAtomValue(addMachineCommand.inFlightAtom) > 0,
    add: (host: string) => addMachineCommand.run(registry, host),
    remove: (host: string) => removeMachineCommand.run(registry, host),
    retry: (host: string) => retryMachineCommand.run(registry, host),
    /** `selectChat` stores the chat that the reloaded window opens. */
    moveTo: async (host: string | null, selectChat?: () => void): Promise<MachineCommandResult> => {
      const result = await moveWindowCommand.run(registry, host)
      if (result.ok) {
        storeWindowMachine(host)
        if (selectChat) {
          selectChat()
          openChatAfterReload()
        }
        window.location.reload()
      }
      return result
    },
  }
}
