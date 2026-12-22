import type { StoredHarnessInstance } from '@watchtower/shared/schemas/harness-settings'
import * as Context from 'effect/Context'
import * as Effect from 'effect/Effect'
import * as Layer from 'effect/Layer'
import * as Schema from 'effect/Schema'
import type * as Scope from 'effect/Scope'

/** Can carry decrypted secrets in `env`: never send it over RPC or log it (ADR 0049). */
export interface HarnessLaunch {
  readonly command: string
  readonly args: readonly string[]
  readonly env: Readonly<Record<string, string>>
  /** Removed from the inherited environment before `env` is applied. */
  readonly scrubEnv?: readonly string[]
  readonly cwd?: string
  readonly version?: string
  /** Shown with the instance's status while this launch works but needs the user's attention. */
  readonly warning?: string
  /** The agent refuses a session without an account, so a session that opens proves one. */
  readonly sessionNeedsAccount?: boolean
  /**
   * Acquired in the Scope of the launched process and layered over `env`. Resolution and detection
   * never run it.
   */
  readonly prepareSession?: Effect.Effect<Readonly<Record<string, string>>, HarnessLaunchUnavailable, Scope.Scope>
}

/** `message` is a fixed, user-facing sentence with no paths or secrets. */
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
  /** Decrypted. */
  readonly environment: Readonly<Record<string, string>>
  /** Decrypted. */
  readonly secrets: Readonly<Record<string, string>>
}

/** For drivers that are not plain CLIs found on PATH: `acp-registry` and `antigravity`. */
export class HarnessLaunchers extends Context.Service<
  HarnessLaunchers,
  {
    readonly acpRegistry: (input: HarnessLauncherInput) => Effect.Effect<HarnessLaunch, HarnessLaunchUnavailable>
    readonly antigravity: (input: HarnessLauncherInput) => Effect.Effect<HarnessLaunch, HarnessLaunchUnavailable>
  }
>()('watchtower/core/HarnessLaunchers') {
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
