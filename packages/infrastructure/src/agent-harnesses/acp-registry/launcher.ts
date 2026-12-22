import type {
  HarnessLaunch,
  HarnessLauncherInput,
  HarnessLaunchUnavailable,
} from '@watchtower/core/ports/harness-launchers'
import * as Context from 'effect/Context'
import type * as Effect from 'effect/Effect'
import * as Layer from 'effect/Layer'

import { AcpRegistry } from './service.js'

export class AcpRegistryLauncher extends Context.Service<
  AcpRegistryLauncher,
  { readonly resolve: (input: HarnessLauncherInput) => Effect.Effect<HarnessLaunch, HarnessLaunchUnavailable> }
>()('watchtower/infrastructure/AcpRegistryLauncher') {}

export const acpRegistryLauncherLayer: Layer.Layer<AcpRegistryLauncher, never, AcpRegistry> = Layer.effect(
  AcpRegistryLauncher,
  AcpRegistry.useSync(registry => AcpRegistryLauncher.of({ resolve: registry.launch })),
)
