import { ExternalEditors } from '@watchtower/core/ports/external-editors'
import { ExternalEditorsRpcError, ExternalEditorsRpcGroup } from '@watchtower/shared/rpc/external-editors'
import * as Effect from 'effect/Effect'

import { rpcBoundary } from '@/platform/electron/main/rpc/rpc-boundary.js'

/** Listing cannot fail by design; a defect is logged and crosses as `unavailable`. */
const boundary = rpcBoundary({
  op: 'rpc.external-editors',
  expected: (error: never): undefined => error,
  unexpected: () =>
    new ExternalEditorsRpcError({ code: 'unavailable', message: 'Installed editors could not be listed.' }),
})

/** The installed code editors for the application window. */
export const externalEditorsHandlers = ExternalEditorsRpcGroup.toLayer(
  Effect.gen(function* () {
    const editors = yield* ExternalEditors
    return {
      'editors:list': ({ refresh }) => boundary.effect(editors.list({ refresh })),
    }
  }),
)
