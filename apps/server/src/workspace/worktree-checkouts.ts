import { WorkspaceCheckouts } from '@watchtower/core/ports/workspace-checkouts'
import * as Context from 'effect/Context'
import * as Deferred from 'effect/Deferred'
import * as Effect from 'effect/Effect'
import * as Layer from 'effect/Layer'

type Checkouts = WorkspaceCheckouts['Service']

/**
 * WorkspaceCheckouts is built on top of the host's store, so the host reads it through this handle,
 * bound once the graph is built.
 */
export class WorktreeCheckouts extends Context.Service<
  WorktreeCheckouts,
  {
    readonly createWorktree: Checkouts['createWorktree']
    readonly bind: (checkouts: Checkouts) => Effect.Effect<void>
  }
>()('watchtower/main/WorktreeCheckouts') {
  static readonly layer: Layer.Layer<WorktreeCheckouts> = Layer.effect(
    WorktreeCheckouts,
    Effect.gen(function* () {
      const bound = yield* Deferred.make<Checkouts>()
      return WorktreeCheckouts.of({
        createWorktree: request =>
          Effect.flatMap(Deferred.await(bound), checkouts => checkouts.createWorktree(request)),
        bind: checkouts => Deferred.succeed(bound, checkouts).pipe(Effect.asVoid),
      })
    }),
  )

  static readonly bindLive: Layer.Layer<never, never, WorktreeCheckouts | WorkspaceCheckouts> = Layer.effectDiscard(
    Effect.gen(function* () {
      const handle = yield* WorktreeCheckouts
      yield* handle.bind(yield* WorkspaceCheckouts)
    }),
  )
}
