import { ExecutionServiceError } from '@watchtower/core/application/execution/execution-service-error'
import { WorkspaceDelegationRpcGroup } from '@watchtower/shared/rpc/workspace-delegations'
import { DelegationError } from '@watchtower/shared/schemas/delegation'
import * as Effect from 'effect/Effect'
import * as Layer from 'effect/Layer'
import * as Schedule from 'effect/Schedule'
import * as Schema from 'effect/Schema'

import { rpcBoundary } from '@/platform/electron/main/rpc/rpc-boundary.js'
import { WorkspaceHost } from '@/platform/electron/main/workspace/host.js'

const isDelegationError = Schema.is(DelegationError)

const unavailable = () => new DelegationError({ code: 'unavailable', message: 'Delegation is unavailable.' })

/**
 * Execution is retired with a failed worker generation and comes back with the next one, about a second later. It is
 * an expected state, not a fault, so it is not logged as one.
 */
const isReacquiring = (error: unknown): boolean =>
  error instanceof ExecutionServiceError && error.reason === 'service-stopped'

/** Any failure outside the delegation contract is reported as unavailable, with no internal detail. */
const safe = rpcBoundary({
  op: 'rpc.delegations',
  expected: (error: unknown) => (isDelegationError(error) ? error : isReacquiring(error) ? unavailable() : undefined),
  unexpected: unavailable,
  interrupted: unavailable,
}).effect

/**
 * A read made while the workspace is re-acquired waits for the next generation, about three seconds at most, instead
 * of failing. After that it fails as `unavailable`, and the renderer's next poll asks again.
 */
const awaitReacquired = <A, E, R>(read: Effect.Effect<A, E, R>) =>
  Effect.retry(read, { while: isReacquiring, times: 5, schedule: Schedule.exponential('100 millis') })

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
