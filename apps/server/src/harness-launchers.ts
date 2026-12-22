import { HarnessLaunchers } from '@watchtower/core/ports/harness-launchers'
import { AcpRegistryLauncher } from '@watchtower/infrastructure/agent-harnesses/acp-registry/index'
import * as Effect from 'effect/Effect'
import * as Layer from 'effect/Layer'
import type { ChildProcessSpawner } from 'effect/process/ChildProcessSpawner'

export interface HarnessLaunchersOptions {
  /** Without one, Antigravity instances report unavailable. */
  readonly antigravity?: Effect.Effect<HarnessLaunchers['Service']['antigravity'], never, ChildProcessSpawner>
}

export const harnessLaunchersLayer = (
  options: HarnessLaunchersOptions = {},
): Layer.Layer<HarnessLaunchers, never, AcpRegistryLauncher | ChildProcessSpawner> =>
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
