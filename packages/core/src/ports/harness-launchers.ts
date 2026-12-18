import type { StoredHarnessInstance } from '@watchtower/shared/schemas/harness-settings'
import * as Context from 'effect/Context'
import * as Effect from 'effect/Effect'
import * as Layer from 'effect/Layer'
import * as Schema from 'effect/Schema'
import type * as Scope from 'effect/Scope'

/** A fully resolved process launch for an ACP-speaking Harness Instance (ADR 0049). Main-only: it can carry
 *  decrypted secrets in `env`, so it never crosses RPC and is never logged. */
export interface HarnessLaunch {
  readonly command: string
  readonly args: readonly string[]
  /** Variables layered over the scrubbed host environment (instance env and driver-specific values). */
  readonly env: Readonly<Record<string, string>>
  /** Variable names removed from the inherited host environment before `env` is applied. */
  readonly scrubEnv?: readonly string[]
  readonly cwd?: string
  /** Version reported by the resolver (managed release record or registry version), when known. */
  readonly version?: string
  /** Per-process resources acquired in the Scope of the process that runs this launch (created on start, released
   *  on exit). Its variables are layered over `env`. Resolution and detection never run it. */
  readonly prepareSession?: Effect.Effect<Readonly<Record<string, string>>, HarnessLaunchUnavailable, Scope.Scope>
}

/** Why an instance cannot launch. `message` is a fixed, user-facing sentence with no paths or secrets. */
export class HarnessLaunchUnavailable extends Schema.TaggedError<HarnessLaunchUnavailable>()(
  'HarnessLaunchUnavailable',
  {
    reason: Schema.Literals([
      'not-installed',
      'not-prepared',
      'runner-unavailable',
      'unsupported-platform',
      'invalid-config',
      'secret-unavailable',
      'withdrawn',
      'unavailable',
    ]),
    message: Schema.String,
  },
) {}

export interface HarnessLauncherInput {
  readonly instanceId: string
  readonly instance: StoredHarnessInstance
  /** Decrypted environment of the instance (HarnessSettingsStore.resolvedEnvironment). */
  readonly environment: Readonly<Record<string, string>>
  /** Decrypted secret config fields (HarnessSettingsStore.resolvedSecretConfig). */
  readonly secrets: Readonly<Record<string, string>>
}

/**
 * Launch resolvers for drivers that are not plain PATH-detected CLIs: `acp-registry` (registry or local ACP
 * agents) and `antigravity` (managed runtime or custom binary). The runtime connection catalog asks these for
 * every enabled instance of those drivers; the B1-registry and B1-antigravity slices provide implementations.
 */
export class HarnessLaunchers extends Context.Service<
  HarnessLaunchers,
  {
    readonly acpRegistry: (input: HarnessLauncherInput) => Effect.Effect<HarnessLaunch, HarnessLaunchUnavailable>
    readonly antigravity: (input: HarnessLauncherInput) => Effect.Effect<HarnessLaunch, HarnessLaunchUnavailable>
  }
>()('watchtower/core/HarnessLaunchers') {
  /** Default until the real resolvers are composed: every external instance reports unavailable. */
  static readonly unavailable: Layer.Layer<HarnessLaunchers> = Layer.succeed(
    HarnessLaunchers,
    HarnessLaunchers.of({
      acpRegistry: () =>
        Effect.fail(
          new HarnessLaunchUnavailable({
            reason: 'unavailable',
            message: 'ACP agents are not available in this build.',
          }),
        ),
      antigravity: () =>
        Effect.fail(
          new HarnessLaunchUnavailable({
            reason: 'unavailable',
            message: 'Antigravity is not available in this build.',
          }),
        ),
    }),
  )
}
