import * as Effect from 'effect/Effect'

import { HarnessAuthService } from '@/infrastructure/agent-harnesses/harness-auth/service.js'
import { HarnessAuthRpcGroup } from '@/shared/rpc/harness-auth.js'

export function harnessAuthHandlers() {
  return HarnessAuthRpcGroup.toLayer(
    Effect.gen(function* () {
      const service = yield* HarnessAuthService
      return {
        'harnessAuth:state': ({ instanceId }) => service.state(instanceId),
        'harnessAuth:start': service.start,
        'harnessAuth:respond': service.respond,
        'harnessAuth:complete': service.complete,
        'harnessAuth:cancel': service.cancel,
        'harnessAuth:logout': ({ instanceId }) => service.logout(instanceId),
      }
    }),
  )
}
