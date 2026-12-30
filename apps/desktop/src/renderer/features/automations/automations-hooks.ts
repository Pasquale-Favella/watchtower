import { RegistryContext, useAtomValue } from '@effect/atom-react'
import type { AutomationChat } from '@watchtower/shared/schemas/automation'
import type { ScheduleId } from '@watchtower/shared/schemas/schedule'
import { useContext } from 'react'

import { useWorkspaceNavigation, useWorkspaceQuery } from '@/renderer/features/workspace/public.js'
import type { IsolatedCommand } from '@/renderer/platform/atoms/rpc-command.js'
import { remoteErrorOf } from '@/renderer/platform/hooks/use-remote-query.js'
import { reportOperation } from '@/renderer/platform/lib/error-toast.js'
import { navigateToSection } from '@/renderer/platform/navigation.js'

import {
  type AutomationEdit,
  automationRunsSlot,
  automationsSlot,
  deleteAutomationCommand,
  enableAutomationCommand,
  listRequest,
  runAutomationCommand,
  saveAutomationCommand,
} from './automations-atoms.js'

export const useAutomations = () => useWorkspaceQuery(automationsSlot, listRequest)
export const useAutomationRuns = (id: ScheduleId) => useWorkspaceQuery(automationRunsSlot, { id })

function useAutomationCommand<Arg, Value>(command: IsolatedCommand<Arg, Value>, name: string, failure: string) {
  const registry = useContext(RegistryContext)
  const running = useAtomValue(command.inFlightAtom) > 0
  /** `target` names what the command acts on, so a retry replaces only its own failure. */
  const run = (target: string, arg: Arg): Promise<boolean> =>
    reportOperation(
      `automations:${name}:${target}`,
      failure,
      command.run(registry, arg).finally(() => registry.set(automationsSlot.refreshAtom, undefined)),
      cause => remoteErrorOf(cause).message,
    )
  return { run, running }
}

export function useAutomationActions() {
  const save = useAutomationCommand(saveAutomationCommand, 'save', "Couldn't save the automation")
  const enable = useAutomationCommand(enableAutomationCommand, 'enable', "Couldn't change the automation")
  const start = useAutomationCommand(runAutomationCommand, 'run', "Couldn't start the automation")
  const remove = useAutomationCommand(deleteAutomationCommand, 'delete', "Couldn't delete the automation")
  return {
    save: (edit: AutomationEdit) => save.run(edit.id ?? 'new', edit),
    saving: save.running,
    setEnabled: (id: ScheduleId, enabled: boolean) => enable.run(id, { id, enabled }),
    runNow: (id: ScheduleId) => start.run(id, id),
    starting: start.running,
    remove: (id: ScheduleId) => remove.run(id, id),
  }
}

export function useOpenAutomationChat() {
  const { openChat } = useWorkspaceNavigation()
  return (chat: Pick<AutomationChat, 'projectId' | 'taskId' | 'conversationId'>) => {
    openChat(chat)
    navigateToSection('workspace')
  }
}

export const useOpenAutomations = () => () => navigateToSection('automations')
