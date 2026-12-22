import { ExternalEditors } from '@watchtower/core/ports/external-editors'
import { rpcBoundary } from '@watchtower/infrastructure/rpc/rpc-boundary'
import { ExternalEditorsRpcError, ExternalEditorsRpcGroup } from '@watchtower/shared/rpc/external-editors'
import * as Effect from 'effect/Effect'

const boundary = rpcBoundary({
  op: 'rpc.external-editors',
  expected: (error: never): undefined => error,
  unexpected: () =>
    new ExternalEditorsRpcError({ code: 'unavailable', message: 'Installed editors could not be listed.' }),
})

export const externalEditorsHandlers = ExternalEditorsRpcGroup.toLayer(
  Effect.gen(function* () {
    const editors = yield* ExternalEditors
    return {
      'editors:list': ({ refresh }) => boundary.effect(editors.list({ refresh })),
    }
  }),
)
