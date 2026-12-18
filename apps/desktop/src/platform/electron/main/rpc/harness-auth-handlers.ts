import { HarnessAuthService } from '@watchtower/infrastructure/agent-harnesses/harness-auth/service'
import { HarnessAuthRpcError, HarnessAuthRpcGroup, harnessAuthRpcMessages } from '@watchtower/shared/rpc/harness-auth'
import * as Effect from 'effect/Effect'

import { rpcBoundary } from '@/platform/electron/main/rpc/rpc-boundary.js'

/** The service already fails with the wire error; only defects are logged, and they cross as `unavailable`. */
const guard = rpcBoundary({
  op: 'rpc.harness-auth',
  expected: (error: HarnessAuthRpcError) => error,
  unexpected: () => new HarnessAuthRpcError({ code: 'unavailable', message: harnessAuthRpcMessages.unavailable }),
}).effect

export function harnessAuthHandlers() {
  return HarnessAuthRpcGroup.toLayer(
    Effect.gen(function* () {
      const service = yield* HarnessAuthService
      return {
        'harnessAuth:state': ({ instanceId }) => guard(service.state(instanceId)),
        'harnessAuth:start': input => guard(service.start(input)),
        'harnessAuth:respond': input => guard(service.respond(input)),
        'harnessAuth:complete': input => guard(service.complete(input)),
        'harnessAuth:cancel': input => guard(service.cancel(input)),
        'harnessAuth:logout': ({ instanceId }) => guard(service.logout(instanceId)),
      }
    }),
  )
}
