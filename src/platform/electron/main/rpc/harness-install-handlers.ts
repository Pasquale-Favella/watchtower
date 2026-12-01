import * as Effect from 'effect/Effect'

import { HarnessInstallService } from '@/infrastructure/agent-harnesses/antigravity/install-service.js'
import { HarnessInstallRpcGroup } from '@/shared/rpc/harness-install.js'

export function harnessInstallHandlers() {
  return HarnessInstallRpcGroup.toLayer(
    Effect.gen(function* () {
      const service = yield* HarnessInstallService
      return {
        'harnessInstall:state': ({ driver }) => service.state(driver),
        'harnessInstall:start': ({ driver }) => service.start(driver),
        'harnessInstall:cancel': service.cancel,
        'harnessInstall:remove': ({ driver }) => service.remove(driver),
      }
    }),
  )
}
