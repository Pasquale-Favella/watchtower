import * as Effect from 'effect/Effect'
import * as Layer from 'effect/Layer'

import { HarnessMaintenance, HarnessMaintenanceError } from '@/core/ports/harness-maintenance.js'
import {
  HarnessMaintenanceRpcError,
  HarnessMaintenanceRpcGroup,
  harnessMaintenanceRpcMessages,
} from '@/shared/rpc/harness-maintenance.js'
import { isHarnessKind } from '@/shared/schemas/harness-drivers.js'

const rpcError = (code: HarnessMaintenanceRpcError['code']) =>
  new HarnessMaintenanceRpcError({ code, message: harnessMaintenanceRpcMessages[code] })

const toRpcError = (error: HarnessMaintenanceError) => rpcError(error.code)

/** Only the default instance of a spec-backed kind (id = kind) has a maintained CLI today (ADR 0049). */
const kindOf = (instanceId: string) =>
  isHarnessKind(instanceId)
    ? Effect.succeed(instanceId)
    : Effect.fail(new HarnessMaintenanceError({ code: 'not-detected' }))

/** Thin transport over the main-owned Harness Maintenance service (ADR 0048). Defects surface as fixed
 *  codes, never as tool output. */
export function harnessMaintenanceHandlers() {
  return Layer.unwrap(
    Effect.gen(function* () {
      // Optional so a composition without the service answers `unavailable` instead of failing to build.
      const service = yield* Effect.serviceOption(HarnessMaintenance)
      if (service._tag === 'None') {
        const unavailable = () => Effect.fail(rpcError('unavailable'))
        return HarnessMaintenanceRpcGroup.toLayer({
          'harnessMaintenance:list': unavailable,
          'harnessMaintenance:check': unavailable,
          'harnessMaintenance:update': unavailable,
        })
      }
      const maintenance = service.value
      return HarnessMaintenanceRpcGroup.toLayer({
        'harnessMaintenance:list': () => maintenance.list,
        'harnessMaintenance:check': ({ instanceId }) =>
          (instanceId === undefined ? maintenance.check() : Effect.flatMap(kindOf(instanceId), maintenance.check)).pipe(
            Effect.mapError(toRpcError),
            Effect.catchDefect(() => Effect.fail(rpcError('check-failed'))),
          ),
        'harnessMaintenance:update': ({ instanceId }) =>
          Effect.flatMap(kindOf(instanceId), maintenance.update).pipe(
            Effect.mapError(toRpcError),
            Effect.catchDefect(() => Effect.fail(rpcError('update-failed'))),
          ),
      })
    }),
  )
}
