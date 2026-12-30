import { type DirectorService, readDirectorOverview } from '@watchtower/core/application/commands/director-service'
import { ExecutionServiceError } from '@watchtower/core/application/execution/execution-service-error'
import { rpcBoundary } from '@watchtower/infrastructure/rpc/rpc-boundary'
import { DirectorRpcGroup } from '@watchtower/shared/rpc/director'
import { DirectorError } from '@watchtower/shared/schemas/director'
import * as Effect from 'effect/Effect'
import * as Layer from 'effect/Layer'
import * as Schedule from 'effect/Schedule'
import * as Schema from 'effect/Schema'

import { WorkspaceHost } from '../workspace/host.js'

const isDirectorError = Schema.is(DirectorError)
const unavailable = () => new DirectorError({ code: 'unavailable', message: 'Director is unavailable right now.' })

/** A failed worker generation is replaced in about a second, so this is not logged as a fault. */
const isReacquiring = (error: unknown): boolean =>
  error instanceof ExecutionServiceError && error.reason === 'service-stopped'

const safe = rpcBoundary({
  op: 'rpc.director',
  expected: (error: unknown) => (isDirectorError(error) ? error : isReacquiring(error) ? unavailable() : undefined),
  unexpected: unavailable,
  interrupted: unavailable,
}).effect

export const directorHandlers = Layer.unwrap(
  Effect.gen(function* () {
    const host = yield* WorkspaceHost
    const run = <A, E>(use: (director: DirectorService['Service']) => Effect.Effect<A, E>) =>
      Effect.andThen(
        host.ensureOpen,
        host.withExecution((_execution, _ownerEpoch, _delegations, director) => use(director)),
      )
    const call = <A, E>(use: (director: DirectorService['Service']) => Effect.Effect<A, E>) => safe(run(use))
    const read = <A, E>(use: (director: DirectorService['Service']) => Effect.Effect<A, E>) =>
      safe(
        run(use).pipe(Effect.retry({ while: isReacquiring, times: 5, schedule: Schedule.exponential('100 millis') })),
      )
    return DirectorRpcGroup.toLayer({
      'director:overview': () => safe(Effect.andThen(host.ensureOpen, readDirectorOverview(host.store))),
      'director:openChat': ({ fresh }) => read(director => director.openChat(fresh)),
      'director:saveSettings': settings => call(director => director.saveSettings(settings)),
      'director:checkNow': () => call(director => director.checkNow),
      'director:approve': ({ proposalId, message, lesson }) =>
        call(director => director.approve(proposalId, message, lesson)),
      'director:dismiss': ({ proposalId, lesson }) => call(director => director.dismiss(proposalId, lesson)),
      'director:saveLesson': ({ id, ...draft }) => call(director => director.saveLesson(draft, id)),
      'director:deleteLesson': ({ id }) => call(director => director.deleteLesson(id)),
    })
  }),
)
