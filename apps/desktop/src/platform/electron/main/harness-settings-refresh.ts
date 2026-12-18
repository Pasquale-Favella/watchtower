import * as Context from 'effect/Context'
import * as Effect from 'effect/Effect'
import * as Layer from 'effect/Layer'
import * as Option from 'effect/Option'
import * as Ref from 'effect/Ref'
import type * as Scope from 'effect/Scope'

/**
 * The Harness Settings refresh the Workspace host installs once it is built. Harness Maintenance runs it after an
 * update; the shared composition cannot depend on the host directly, which is built on top of it.
 */
export class HarnessSettingsRefresh extends Context.Service<
  HarnessSettingsRefresh,
  {
    /** Installs `refresh` for the lifetime of the caller's scope. */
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
