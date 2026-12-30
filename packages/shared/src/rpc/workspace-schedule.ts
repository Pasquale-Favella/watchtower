import { Rpc } from 'effect/rpc'
import * as Schema from 'effect/Schema'

import * as Schedule from '../schemas/schedule.js'
import * as Store from '../schemas/workspace-store.js'

const error = Store.WorkspaceStoreError

export const workspaceScheduleWorkerRpcs = [
  Rpc.make('workspace-worker:listSchedules', {
    payload: Schema.Struct({}),
    success: Schema.Array(Schedule.scheduleSchema),
    error,
  }),
  Rpc.make('workspace-worker:claimSchedule', {
    payload: Schedule.claimScheduleCommandSchema,
    success: Schema.NullOr(Schedule.scheduleRunSchema),
    error,
  }),
  Rpc.make('workspace-worker:rearmSchedule', {
    payload: Schedule.rearmScheduleCommandSchema,
    success: Schema.Void,
    error,
  }),
  Rpc.make('workspace-worker:getQueuedScheduleRun', {
    payload: Schema.Struct({ runId: Schedule.scheduleRunIdSchema }),
    success: Schema.NullOr(Schedule.queuedScheduleRunSchema),
    error,
  }),
  Rpc.make('workspace-worker:settleScheduleRun', {
    payload: Schedule.settleScheduleRunCommandSchema,
    success: Schema.Void,
    error,
  }),
] as const
