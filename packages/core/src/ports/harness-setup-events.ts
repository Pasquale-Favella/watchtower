import type { HarnessAuthState } from '@watchtower/shared/schemas/harness-auth'
import * as Context from 'effect/Context'
import * as Effect from 'effect/Effect'
import * as Layer from 'effect/Layer'

export class HarnessSetupEvents extends Context.Service<
  HarnessSetupEvents,
  {
    readonly publishAuth: (state: HarnessAuthState) => Effect.Effect<void>
  }
>()('watchtower/core/HarnessSetupEvents') {
  static readonly fromCallbacks = (callbacks: {
    readonly onAuthChange: (state: HarnessAuthState) => void
  }): Layer.Layer<HarnessSetupEvents> =>
    Layer.succeed(
      HarnessSetupEvents,
      HarnessSetupEvents.of({
        publishAuth: state =>
          Effect.sync(() => callbacks.onAuthChange(state)).pipe(Effect.catchDefect(() => Effect.void)),
      }),
    )

  static readonly noop: Layer.Layer<HarnessSetupEvents> = HarnessSetupEvents.fromCallbacks({
    onAuthChange: () => undefined,
  })
}
