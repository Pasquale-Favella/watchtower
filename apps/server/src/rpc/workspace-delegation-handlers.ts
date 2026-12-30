import { rpcBoundary } from '@watchtower/infrastructure/rpc/rpc-boundary'
import { WorkspaceDelegationRpcGroup } from '@watchtower/shared/rpc/workspace-delegations'
import { DelegationError } from '@watchtower/shared/schemas/delegation'
import * as Effect from 'effect/Effect'
import * as Layer from 'effect/Layer'
import * as Schema from 'effect/Schema'

import { WorkspaceHost } from '../workspace/host.js'
import { awaitReacquired, isReacquiring } from './worker-reacquire.js'

const isDelegationError = Schema.is(DelegationError)

const unavailable = () => new DelegationError({ code: 'unavailable', message: 'Delegation is unavailable.' })

/** Any other failure crosses as unavailable, with no internal detail. */
const safe = rpcBoundary({
  op: 'rpc.delegations',
  expected: (error: unknown) => (isDelegationError(error) ? error : isReacquiring(error) ? unavailable() : undefined),
  unexpected: unavailable,
  interrupted: unavailable,
}).effect

export const workspaceDelegationHandlers = Layer.unwrap(
  Effect.gen(function* () {
    const host = yield* WorkspaceHost
    const ready = <A, E, R>(effect: Effect.Effect<A, E, R>) => safe(Effect.andThen(host.ensureOpen, effect))
    const readWhenReady = <A, E, R>(effect: Effect.Effect<A, E, R>) =>
      safe(awaitReacquired(Effect.andThen(host.ensureOpen, effect)))
    return WorkspaceDelegationRpcGroup.toLayer({
      'delegation:list': ({ parentTaskId, parentRunId, limit }) =>
        readWhenReady(
          host.withExecution((_execution, _ownerEpoch, delegations) =>
            delegations.listForTask({ taskId: parentTaskId, runId: parentRunId, limit: limit ?? 50 }),
          ),
        ),
      'delegation:get': ({ delegationId }) =>
        ready(
          host.store
            .getDelegation(delegationId)
            .pipe(
              Effect.flatMap(record =>
                record
                  ? Effect.succeed(record)
                  : Effect.fail(new DelegationError({ code: 'not-found', message: 'Delegation was not found.' })),
              ),
            ),
        ),
      'delegation:cancel': ({ delegationId }) =>
        ready(host.withExecution((_execution, _ownerEpoch, delegations) => delegations.cancelFromUser(delegationId))),
    })
  }),
)
