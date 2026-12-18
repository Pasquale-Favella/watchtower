import type { HarnessMaintenanceRpcError } from '@watchtower/shared/rpc/harness-maintenance'
import type { HarnessInstanceId } from '@watchtower/shared/schemas/harness-drivers'
import type { HarnessMaintenanceRow, HarnessMaintenanceRows } from '@watchtower/shared/schemas/harness-maintenance'
import * as Effect from 'effect/Effect'
import * as Atom from 'effect/reactivity/Atom'
import type * as AtomRegistry from 'effect/reactivity/AtomRegistry'
import { RpcClientError } from 'effect/rpc/RpcClientError'

import { runIsolatedCommand } from '@/renderer/platform/atoms/rpc-command'
import { createRpcQuerySlot } from '@/renderer/platform/atoms/rpc-query'
import { ApplicationClient } from '@/renderer/platform/lib/application-rpc'

export const HARNESS_MAINTENANCE_REQUEST = {}

export interface HarnessMaintenanceCheckRequest {
  readonly instanceId?: HarnessInstanceId
}
export type HarnessMaintenanceCheckResult =
  { readonly ok: true; readonly rows: HarnessMaintenanceRows } | { readonly ok: false; readonly message: string }
export type HarnessMaintenanceUpdateResult =
  { readonly ok: true; readonly row: HarnessMaintenanceRow } | { readonly ok: false; readonly message: string }

const failureMessage = (error: HarnessMaintenanceRpcError | RpcClientError): string =>
  error instanceof RpcClientError ? 'Application connection unavailable. Reconnecting.' : error.message

export function createHarnessMaintenanceAtoms(client: typeof ApplicationClient = ApplicationClient) {
  const rowsSlot = createRpcQuerySlot({
    key: () => 'harness-maintenance',
    query: (_request: typeof HARNESS_MAINTENANCE_REQUEST, selectionId) =>
      client.query('harnessMaintenance:list', undefined, { serializationKey: selectionId }),
  })

  // Commands call the RPC client themselves and run on a private atom per call (`runIsolatedCommand`).
  // `client.mutation(tag)` is one shared atom per tag, so concurrent calls through it interrupt each other and all
  // resolve with the last result.

  const checkEffect = (registry: AtomRegistry.AtomRegistry, request: HarnessMaintenanceCheckRequest) =>
    Effect.gen(function* () {
      const payload = request.instanceId === undefined ? {} : { instanceId: request.instanceId }
      const result = yield* Effect.result(Effect.flatMap(client, rpc => rpc('harnessMaintenance:check', payload)))
      if (result._tag === 'Failure')
        return { ok: false, message: failureMessage(result.failure) } satisfies HarnessMaintenanceCheckResult
      registry.set(rowsSlot.refreshAtom, undefined)
      return { ok: true, rows: result.success } satisfies HarnessMaintenanceCheckResult
    })
  /** Runs version checks for one Harness Instance, or every detected one when `instanceId` is omitted. */
  const checkHarnessVersions = (registry: AtomRegistry.AtomRegistry, request: HarnessMaintenanceCheckRequest) =>
    runIsolatedCommand(
      registry,
      () => client.runtime.fn<HarnessMaintenanceCheckRequest>()((req, get) => checkEffect(get.registry, req)),
      request,
    )

  /** Queues the update of one Harness Instance's CLI and refreshes the rows. Each call is independent of any other. */
  const updateHarnessEffect = (registry: AtomRegistry.AtomRegistry, instanceId: HarnessInstanceId) =>
    Effect.gen(function* () {
      const result = yield* Effect.result(
        Effect.flatMap(client, rpc => rpc('harnessMaintenance:update', { instanceId })),
      )
      if (result._tag === 'Failure')
        return { ok: false, message: failureMessage(result.failure) } satisfies HarnessMaintenanceUpdateResult
      registry.set(rowsSlot.refreshAtom, undefined)
      return { ok: true, row: result.success } satisfies HarnessMaintenanceUpdateResult
    })
  /** Concurrent calls for different instances each resolve with their own row. */
  const updateHarness = (registry: AtomRegistry.AtomRegistry, request: { readonly instanceId: HarnessInstanceId }) =>
    runIsolatedCommand(
      registry,
      () =>
        client.runtime.fn<{ readonly instanceId: HarnessInstanceId }>()((req, get) =>
          updateHarnessEffect(get.registry, req.instanceId),
        ),
      request,
    )

  /** Written by the app lifecycle on `HarnessMaintenanceChanged`; re-reads the rows query. */
  const harnessMaintenanceChangedAtom = Atom.writable(
    get => get(rowsSlot.resultAtom),
    (context, _rows: HarnessMaintenanceRows) => context.set(rowsSlot.refreshAtom, undefined),
  )

  return { rowsSlot, checkHarnessVersions, updateHarness, updateHarnessEffect, harnessMaintenanceChangedAtom }
}

const defaultHarnessMaintenanceAtoms = createHarnessMaintenanceAtoms()

export const {
  rowsSlot: harnessMaintenanceSlot,
  checkHarnessVersions,
  updateHarness,
  updateHarnessEffect,
  harnessMaintenanceChangedAtom,
} = defaultHarnessMaintenanceAtoms
