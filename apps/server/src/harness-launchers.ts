import { HarnessLaunchers } from '@watchtower/core/ports/harness-launchers'
import type { CommandRunner } from '@watchtower/core/ports/process'
import { AcpRegistryLauncher } from '@watchtower/infrastructure/agent-harnesses/acp-registry/index'
import * as Effect from 'effect/Effect'
import * as Layer from 'effect/Layer'

export interface HarnessLaunchersOptions {
  /** Without one, Antigravity instances report unavailable. */
  readonly antigravity?: Effect.Effect<HarnessLaunchers['Service']['antigravity'], never, CommandRunner>
}

export const harnessLaunchersLayer = (
  options: HarnessLaunchersOptions = {},
): Layer.Layer<HarnessLaunchers, never, AcpRegistryLauncher | CommandRunner> =>
  Layer.effect(
    HarnessLaunchers,
    Effect.gen(function* () {
      const acpRegistry = yield* AcpRegistryLauncher
      const unavailable = yield* HarnessLaunchers.use(Effect.succeed).pipe(Effect.provide(HarnessLaunchers.unavailable))
      return HarnessLaunchers.of({
        acpRegistry: acpRegistry.resolve,
        antigravity: options.antigravity ? yield* options.antigravity : unavailable.antigravity,
      })
    }),
  )
