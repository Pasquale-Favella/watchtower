import * as Context from 'effect/Context'
import * as Effect from 'effect/Effect'
import * as Layer from 'effect/Layer'
import * as Option from 'effect/Option'
import * as Ref from 'effect/Ref'
import type * as Scope from 'effect/Scope'

/**
 * Installed by the Workspace host, which is built on top of the shared composition and so cannot be
 * a dependency of it.
 */
export class HarnessSettingsRefresh extends Context.Service<
  HarnessSettingsRefresh,
  {
    /** Lasts for the caller's scope. */
    readonly install: (refresh: Effect.Effect<void, unknown>) => Effect.Effect<void, never, Scope.Scope>
    readonly current: Effect.Effect<Option.Option<Effect.Effect<void, unknown>>>
  }
>()('watchtower/main/HarnessSettingsRefresh') {
  static readonly layer: Layer.Layer<HarnessSettingsRefresh> = Layer.effect(
    HarnessSettingsRefresh,
    Effect.gen(function* () {
      const installed = yield* Ref.make(Option.none<Effect.Effect<void, unknown>>())
      return HarnessSettingsRefresh.of({
        install: refresh =>
          Effect.acquireRelease(Ref.set(installed, Option.some(refresh)), () => Ref.set(installed, Option.none())),
        current: Ref.get(installed),
      })
    }),
  )
}
