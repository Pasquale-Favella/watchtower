import { HarnessMaintenance, type HarnessMaintenanceError } from '@watchtower/core/ports/harness-maintenance'
import {
  HarnessMaintenanceRpcError,
  HarnessMaintenanceRpcGroup,
  harnessMaintenanceRpcMessages,
} from '@watchtower/shared/rpc/harness-maintenance'
import * as Effect from 'effect/Effect'
import * as Layer from 'effect/Layer'

import { rpcBoundary } from '@/platform/electron/main/rpc/rpc-boundary.js'

const rpcError = (code: HarnessMaintenanceRpcError['code']) =>
  new HarnessMaintenanceRpcError({ code, message: harnessMaintenanceRpcMessages[code] })

const toRpcError = (error: HarnessMaintenanceError) => rpcError(error.code)

/** Expected failures keep their code; a defect is logged and reported as the operation's own failure code. */
const guard = (unexpected: 'check-failed' | 'update-failed') =>
  rpcBoundary({ op: 'rpc.harness-maintenance', expected: toRpcError, unexpected: () => rpcError(unexpected) }).effect
const guardCheck = guard('check-failed')
const guardUpdate = guard('update-failed')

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
        'harnessMaintenance:check': ({ instanceId }) => guardCheck(maintenance.check(instanceId)),
        'harnessMaintenance:update': ({ instanceId }) => guardUpdate(maintenance.update(instanceId)),
      })
    }),
  )
}
