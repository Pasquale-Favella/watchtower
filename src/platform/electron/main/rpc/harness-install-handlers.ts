import * as Effect from 'effect/Effect'

import {
  HarnessInstallRpcError,
  HarnessInstallRpcGroup,
  harnessInstallRpcMessages,
} from '@/shared/rpc/harness-install.js'

const unavailable = () =>
  Effect.fail(new HarnessInstallRpcError({ code: 'unavailable', message: harnessInstallRpcMessages.unavailable }))

/** Placeholder until the Managed Runtime install service replaces it (ADR 0049): every call fails with `unavailable`. */
export function harnessInstallHandlers() {
  return HarnessInstallRpcGroup.toLayer({
    'harnessInstall:state': unavailable,
    'harnessInstall:start': unavailable,
    'harnessInstall:cancel': unavailable,
    'harnessInstall:remove': unavailable,
  })
}
