import * as Effect from 'effect/Effect'
import type * as AtomRegistry from 'effect/reactivity/AtomRegistry'
import { RpcClientError } from 'effect/rpc/RpcClientError'

import { runIsolatedCommand } from '@/renderer/platform/atoms/rpc-command'
import type { ApplicationClient } from '@/renderer/platform/lib/application-rpc'

/** What a Harness setup command resolves with; it never rejects on an RPC failure. */
export type HarnessCommandResult<A> =
  { readonly ok: true; readonly value: A } | { readonly ok: false; readonly message: string }

const failureMessage = (error: { readonly message: string } | RpcClientError): string =>
  error instanceof RpcClientError ? 'Application connection unavailable. Reconnecting.' : error.message

/**
 * Runs one Harness setup RPC on its own atom (`runIsolatedCommand`), so concurrent independent commands each
 * resolve with their own result, then calls `onSuccess` (typically to refresh a query).
 */
export function runHarnessCommand<P, A, E extends { readonly message: string }>(
  registry: AtomRegistry.AtomRegistry,
  client: typeof ApplicationClient,
  payload: P,
  call: (payload: P) => Effect.Effect<A, E | RpcClientError, InstanceType<typeof ApplicationClient>>,
  onSuccess?: (registry: AtomRegistry.AtomRegistry, value: A) => void,
): Promise<HarnessCommandResult<A>> {
  return runIsolatedCommand(
    registry,
    () =>
      client.runtime.fn<P>()((request, get) =>
        Effect.gen(function* () {
          const result = yield* Effect.result(call(request))
          if (result._tag === 'Failure')
            return { ok: false, message: failureMessage(result.failure) } satisfies HarnessCommandResult<A>
          onSuccess?.(get.registry, result.success)
          return { ok: true, value: result.success } satisfies HarnessCommandResult<A>
        }),
      ),
    payload,
  )
}
