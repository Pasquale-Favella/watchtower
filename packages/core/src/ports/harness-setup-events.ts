import type { HarnessAuthState } from '@watchtower/shared/schemas/harness-auth'
import type { HarnessInstallState } from '@watchtower/shared/schemas/harness-install'
import * as Context from 'effect/Context'
import * as Effect from 'effect/Effect'
import * as Layer from 'effect/Layer'

/** Pushes Managed Runtime install and Harness sign-in progress to the app windows (lifecycle
 *  `HarnessInstallChanged` and `HarnessAuthChanged`, ADR 0049). The install and auth services call it after
 *  every state change. */
export class HarnessSetupEvents extends Context.Service<
  HarnessSetupEvents,
  {
    readonly publishInstall: (state: HarnessInstallState) => Effect.Effect<void>
    readonly publishAuth: (state: HarnessAuthState) => Effect.Effect<void>
  }
>()('watchtower/core/HarnessSetupEvents') {
  static readonly fromCallbacks = (callbacks: {
    readonly onInstallChange: (state: HarnessInstallState) => void
    readonly onAuthChange: (state: HarnessAuthState) => void
  }): Layer.Layer<HarnessSetupEvents> =>
    Layer.succeed(
      HarnessSetupEvents,
      HarnessSetupEvents.of({
        publishInstall: state =>
          Effect.sync(() => callbacks.onInstallChange(state)).pipe(Effect.catchDefect(() => Effect.void)),
        publishAuth: state =>
          Effect.sync(() => callbacks.onAuthChange(state)).pipe(Effect.catchDefect(() => Effect.void)),
      }),
    )

  static readonly noop: Layer.Layer<HarnessSetupEvents> = HarnessSetupEvents.fromCallbacks({
    onInstallChange: () => undefined,
    onAuthChange: () => undefined,
  })
}
