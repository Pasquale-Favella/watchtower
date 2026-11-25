import * as Effect from 'effect/Effect'

import { HarnessAuthRpcError, HarnessAuthRpcGroup, harnessAuthRpcMessages } from '@/shared/rpc/harness-auth.js'

const unavailable = () =>
  Effect.fail(new HarnessAuthRpcError({ code: 'unavailable', message: harnessAuthRpcMessages.unavailable }))

/** Placeholder until the Harness sign-in service replaces it (ADR 0049): every call fails with `unavailable`. */
export function harnessAuthHandlers() {
  return HarnessAuthRpcGroup.toLayer({
    'harnessAuth:state': unavailable,
    'harnessAuth:start': unavailable,
    'harnessAuth:respond': unavailable,
    'harnessAuth:complete': unavailable,
    'harnessAuth:cancel': unavailable,
    'harnessAuth:logout': unavailable,
  })
}
