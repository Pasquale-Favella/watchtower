import * as Effect from 'effect/Effect'
import * as Layer from 'effect/Layer'

import { HarnessMaintenance, type HarnessMaintenanceError } from '@/core/ports/harness-maintenance.js'
import {
  HarnessMaintenanceRpcError,
  HarnessMaintenanceRpcGroup,
  harnessMaintenanceRpcMessages,
} from '@/shared/rpc/harness-maintenance.js'

const rpcError = (code: HarnessMaintenanceRpcError['code']) =>
  new HarnessMaintenanceRpcError({ code, message: harnessMaintenanceRpcMessages[code] })

const toRpcError = (error: HarnessMaintenanceError) => rpcError(error.code)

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
          maintenance.check(instanceId).pipe(
            Effect.mapError(toRpcError),
            Effect.catchDefect(() => Effect.fail(rpcError('check-failed'))),
          ),
        'harnessMaintenance:update': ({ instanceId }) =>
          maintenance.update(instanceId).pipe(
            Effect.mapError(toRpcError),
            Effect.catchDefect(() => Effect.fail(rpcError('update-failed'))),
          ),
      })
    }),
  )
}
