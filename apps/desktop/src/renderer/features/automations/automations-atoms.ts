import type { AutomationDraft } from '@watchtower/shared/schemas/automation'
import type { ScheduleId } from '@watchtower/shared/schemas/schedule'

import { registerScopedWorkspaceQueries } from '@/renderer/features/workspace/public.js'
import { applicationCommand } from '@/renderer/platform/atoms/application-command.js'
import { createRpcQuerySlot } from '@/renderer/platform/atoms/rpc-query.js'
import { ApplicationClient } from '@/renderer/platform/lib/application-rpc.js'

export const listRequest = {}
export const automationsSlot = createRpcQuerySlot({
  key: () => 'automations',
  query: (_: typeof listRequest, serializationKey) =>
    ApplicationClient.query('automations:list', {}, { serializationKey }),
})

interface RunsRequest {
  readonly id: ScheduleId
}
export const automationRunsSlot = createRpcQuerySlot({
  key: ({ id }: RunsRequest) => `automation-runs-${id}`,
  query: (request: RunsRequest, serializationKey) =>
    ApplicationClient.query('automations:runs', request, { serializationKey }),
})

registerScopedWorkspaceQueries([automationsSlot, automationRunsSlot])

export interface AutomationEdit {
  /** Absent for a new one. */
  readonly id?: ScheduleId | undefined
  readonly draft: AutomationDraft
}

export const saveAutomationCommand = applicationCommand((rpc, edit: AutomationEdit) => rpc('automations:save', edit))
export const enableAutomationCommand = applicationCommand(
  (rpc, change: { readonly id: ScheduleId; readonly enabled: boolean }) => rpc('automations:setEnabled', change),
)
export const runAutomationCommand = applicationCommand((rpc, id: ScheduleId) => rpc('automations:runNow', { id }))
export const deleteAutomationCommand = applicationCommand((rpc, id: ScheduleId) => rpc('automations:delete', { id }))
