import type { MachinesRpcError } from '@watchtower/shared/rpc/machines'
import type { Machine } from '@watchtower/shared/schemas/machines'
import * as Effect from 'effect/Effect'
import * as Layer from 'effect/Layer'
import * as Atom from 'effect/reactivity/Atom'
import { RpcClientError } from 'effect/rpc/RpcClientError'
import * as Schedule from 'effect/Schedule'

import { isolatedCommand } from '@/renderer/platform/atoms/rpc-command.js'
import { ApplicationClient, ApplicationProtocolLayer } from '@/renderer/platform/lib/application-rpc.js'
import { type RoleConnectionReadiness, runRoleLifecycle } from '@/renderer/platform/lib/rpc-events.js'
import { storedWindowMachine } from '@/renderer/platform/lib/window-machine.js'
import { runtime } from '@/renderer/platform/renderer-runtime.js'

/** Null until this computer's server reported the list. */
export const machinesAtom = Atom.keepAlive(Atom.make<readonly Machine[] | null>(null))
/** The machine this window works on; null is this computer. */
export const windowMachineAtom = Atom.keepAlive(Atom.make(storedWindowMachine()))
const machinesReadinessAtom = Atom.keepAlive(Atom.make<RoleConnectionReadiness>('inactive'))

export const machinesSubscriptionAtom = runtime(get =>
  Layer.merge(get(ApplicationClient.runtime.layer), ApplicationProtocolLayer),
).atom(get =>
  runRoleLifecycle(get, {
    readinessAtom: machinesReadinessAtom,
    events: () =>
      Effect.gen(function* () {
        const rpc = yield* ApplicationClient
        get.registry.set(windowMachineAtom, yield* rpc('window:machine', undefined))
        return rpc('machines:watch', undefined)
      }),
    apply: (machines, _cursor, registry) =>
      Effect.sync(() => {
        registry.set(machinesAtom, machines)
        return true
      }),
  }),
)

export type MachineCommandResult = { readonly ok: true } | { readonly ok: false; readonly message: string }

const failureMessage = (error: MachinesRpcError | RpcClientError): string =>
  error instanceof RpcClientError ? 'Application connection unavailable. Reconnecting.' : error.message

const asResult = <R>(command: Effect.Effect<void, MachinesRpcError | RpcClientError, R>) =>
  Effect.match(command, {
    onSuccess: (): MachineCommandResult => ({ ok: true }),
    onFailure: (error): MachineCommandResult => ({ ok: false, message: failureMessage(error) }),
  })

const machineCommand = (tag: 'machines:add' | 'machines:remove' | 'machines:retry') =>
  isolatedCommand(() =>
    ApplicationClient.runtime.fn<string>()(host =>
      Effect.flatMap(ApplicationClient, rpc => rpc(tag, { host })).pipe(asResult),
    ),
  )

export const addMachineCommand = machineCommand('machines:add')
export const removeMachineCommand = machineCommand('machines:remove')
export const retryMachineCommand = machineCommand('machines:retry')

/** A window whose machine is out of reach drops its connection every few seconds, so leaving it is tried again. */
export const moveWindowCommand = isolatedCommand(() =>
  ApplicationClient.runtime.fn<string | null>()(host =>
    Effect.flatMap(ApplicationClient, rpc => rpc('window:use-machine', { host })).pipe(
      Effect.retry({ schedule: Schedule.spaced('250 millis'), times: 20 }),
      asResult,
    ),
  ),
)
