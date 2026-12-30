import { Rpc, RpcGroup } from 'effect/rpc'
import * as Schema from 'effect/Schema'

import { machineHostSchema, machineSchema } from '../schemas/machines.js'

const machinesErrorMessages = {
  'already-added': 'This machine is already in the list.',
  'too-many': 'The list of machines is full.',
  'storage-failed': 'The list of machines could not be saved.',
  unavailable: 'Watchtower is still starting. Try again in a moment.',
} as const

export class MachinesRpcError extends Schema.TaggedError<MachinesRpcError>()('MachinesRpcError', {
  code: Schema.Literals(['already-added', 'too-many', 'storage-failed', 'unavailable']),
}) {
  override get message(): string {
    return machinesErrorMessages[this.code]
  }
}

const host = { host: machineHostSchema }

/** The other machines this server is connected to over the user's SSH (ADR 0068). */
export const MachinesRpcGroup = RpcGroup.make(
  /** The current list, then the whole list again after each change. */
  Rpc.make('machines:watch', { success: Schema.Array(machineSchema), error: MachinesRpcError, stream: true }),
  Rpc.make('machines:add', { payload: host, success: Schema.Void, error: MachinesRpcError }),
  Rpc.make('machines:remove', { payload: host, success: Schema.Void, error: MachinesRpcError }),
  /** Connects now instead of at the next automatic attempt. */
  Rpc.make('machines:retry', { payload: host, success: Schema.Void, error: MachinesRpcError }),
)

/** Which machine a window works on. The shell keeps it, because it decides where the window connects. */
export const WindowMachineRpcGroup = RpcGroup.make(
  /** Null is this machine. */
  Rpc.make('window:machine', { success: Schema.NullOr(machineHostSchema) }),
  /** Takes effect when the window loads again. */
  Rpc.make('window:use-machine', { payload: { host: Schema.NullOr(machineHostSchema) }, success: Schema.Void }),
)
