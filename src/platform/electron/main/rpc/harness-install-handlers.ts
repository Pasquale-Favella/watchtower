import * as Effect from 'effect/Effect'

import { HarnessInstallService } from '@/infrastructure/agent-harnesses/antigravity/install-service.js'
import { rpcBoundary } from '@/platform/electron/main/rpc/rpc-boundary.js'
import {
  HarnessInstallRpcError,
  HarnessInstallRpcGroup,
  harnessInstallRpcMessages,
} from '@/shared/rpc/harness-install.js'

/** The service already fails with the wire error; only defects are logged, and they cross as `unavailable`. */
const guard = rpcBoundary({
  op: 'rpc.harness-install',
  expected: (error: HarnessInstallRpcError) => error,
  unexpected: () => new HarnessInstallRpcError({ code: 'unavailable', message: harnessInstallRpcMessages.unavailable }),
}).effect

export function harnessInstallHandlers() {
  return HarnessInstallRpcGroup.toLayer(
    Effect.gen(function* () {
      const service = yield* HarnessInstallService
      return {
        'harnessInstall:state': ({ driver }) => guard(service.state(driver)),
        'harnessInstall:start': ({ driver }) => guard(service.start(driver)),
        'harnessInstall:cancel': input => guard(service.cancel(input)),
        'harnessInstall:remove': ({ driver }) => guard(service.remove(driver)),
      }
    }),
  )
}
