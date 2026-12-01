import { Rpc, RpcGroup } from 'effect/rpc'
import * as Schema from 'effect/Schema'

import { harnessInstanceIdSchema } from '@/shared/schemas/harness-drivers.js'
import { harnessMaintenanceRowSchema, harnessMaintenanceRowsSchema } from '@/shared/schemas/harness-maintenance.js'

export const harnessMaintenanceRpcMessages = {
  unavailable: 'Harness maintenance is unavailable.',
  'not-detected': 'This Harness is not installed.',
  'not-updatable': 'This Harness must be updated manually.',
  busy: 'An update for this Harness is already running.',
  'check-failed': 'The version check failed.',
  'update-failed': 'The Harness update failed.',
} as const

export class HarnessMaintenanceRpcError extends Schema.TaggedError<HarnessMaintenanceRpcError>()(
  'HarnessMaintenanceRpcError',
  {
    code: Schema.Literals(['unavailable', 'not-detected', 'not-updatable', 'busy', 'check-failed', 'update-failed']),
    message: Schema.String,
  },
) {}

export const HarnessMaintenanceRpcGroup = RpcGroup.make(
  /** Cached rows; never runs a package manager. */
  Rpc.make('harnessMaintenance:list', {
    success: harnessMaintenanceRowsSchema,
    error: HarnessMaintenanceRpcError,
  }),
  /** Runs version checks (one Harness Instance, or every detected one) and returns all rows. */
  Rpc.make('harnessMaintenance:check', {
    payload: Schema.Struct({ instanceId: Schema.optionalKey(harnessInstanceIdSchema) }),
    success: harnessMaintenanceRowsSchema,
    error: HarnessMaintenanceRpcError,
  }),
  /** Queues the explicit update of one Harness Instance's CLI; progress arrives as HarnessMaintenanceChanged. */
  Rpc.make('harnessMaintenance:update', {
    payload: Schema.Struct({ instanceId: harnessInstanceIdSchema }),
    success: harnessMaintenanceRowSchema,
    error: HarnessMaintenanceRpcError,
  }),
)
