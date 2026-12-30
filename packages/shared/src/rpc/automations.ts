import { Rpc, RpcGroup } from 'effect/rpc'
import * as Schema from 'effect/Schema'

import * as Automation from '../schemas/automation.js'
import { scheduleIdSchema } from '../schemas/schedule.js'

const error = Automation.AutomationError
const target = Schema.Struct({ id: scheduleIdSchema })

export const AutomationsRpcGroup = RpcGroup.make(
  Rpc.make('automations:list', {
    payload: Schema.Struct({}),
    success: Schema.Array(Automation.automationViewSchema),
    error,
  }),
  Rpc.make('automations:runs', { payload: target, success: Schema.Array(Automation.automationRunSchema), error }),
  Rpc.make('automations:save', {
    payload: Schema.Struct({
      /** Absent for a new one. */
      id: Schema.optional(scheduleIdSchema),
      draft: Automation.automationDraftSchema,
    }),
    success: Automation.automationViewSchema,
    error,
  }),
  Rpc.make('automations:setEnabled', {
    payload: Schema.Struct({ id: scheduleIdSchema, enabled: Schema.Boolean }),
    success: Automation.automationViewSchema,
    error,
  }),
  Rpc.make('automations:runNow', { payload: target, success: Schema.Void, error }),
  Rpc.make('automations:delete', { payload: target, success: Schema.Void, error }),
)
