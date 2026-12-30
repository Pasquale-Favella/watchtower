import {
  type DirectorService,
  readDirectorActivity,
  readDirectorLearning,
  readDirectorOverview,
} from '@watchtower/core/application/commands/director-service'
import { rpcBoundary } from '@watchtower/infrastructure/rpc/rpc-boundary'
import { DirectorRpcGroup } from '@watchtower/shared/rpc/director'
import { DirectorError, directorUnavailable } from '@watchtower/shared/schemas/director'
import * as Effect from 'effect/Effect'
import * as Layer from 'effect/Layer'
import * as Schema from 'effect/Schema'

import { WorkspaceHost } from '../workspace/host.js'
import { awaitReacquired, isReacquiring } from './worker-reacquire.js'

const isDirectorError = Schema.is(DirectorError)

const safe = rpcBoundary({
  op: 'rpc.director',
  expected: (error: unknown) =>
    isDirectorError(error) ? error : isReacquiring(error) ? directorUnavailable() : undefined,
  unexpected: directorUnavailable,
  interrupted: directorUnavailable,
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
      safe(awaitReacquired(run(use)))
    return DirectorRpcGroup.toLayer({
      'director:overview': () => safe(Effect.andThen(host.ensureOpen, readDirectorOverview(host.store))),
      'director:activity': ({ projectId }) =>
        safe(Effect.andThen(host.ensureOpen, readDirectorActivity(host.store, projectId))),
      'director:openChat': ({ fresh }) => read(director => director.openChat(fresh)),
      'director:saveSettings': settings => call(director => director.saveSettings(settings)),
      'director:checkNow': () => call(director => director.checkNow),
      'director:approve': ({ proposalId, message, lesson }) =>
        call(director => director.approve(proposalId, message, lesson)),
      'director:dismiss': ({ proposalId }) => call(director => director.dismiss(proposalId)),
      'director:saveLesson': ({ id, ...draft }) => call(director => director.saveLesson(draft, id)),
      'director:learning': () => safe(Effect.andThen(host.ensureOpen, readDirectorLearning(host.store))),
      'director:learn': () => call(director => director.learning.learn),
      'director:approveSuggestion': ({ id, lesson, replaces }) =>
        call(director => director.learning.approve(id, lesson, replaces)),
      'director:rejectSuggestions': ({ ids }) => call(director => director.learning.reject(ids)),
      'director:deleteLesson': ({ id }) => call(director => director.deleteLesson(id)),
    })
  }),
)
