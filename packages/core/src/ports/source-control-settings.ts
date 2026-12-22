import type { ForgeKind } from '@watchtower/shared/schemas/forges'
import type {
  SourceControlSettingsMutation,
  SourceControlSettingsView,
  StoredSourceControlSettings,
} from '@watchtower/shared/schemas/source-control-settings'
import * as Context from 'effect/Context'
import type * as Effect from 'effect/Effect'
import type * as Redacted from 'effect/Redacted'
import * as Schema from 'effect/Schema'
import type * as Stream from 'effect/Stream'

export class SourceControlSettingsError extends Schema.TaggedError<SourceControlSettingsError>()(
  'SourceControlSettingsError',
  {
    code: Schema.Literals([
      'encryption-unavailable',
      'encryption-failed',
      'decryption-failed',
      'invalid-settings',
      'persist-failed',
      /** The public host of a forge can only be turned off, not removed. */
      'built-in-host',
      'unknown-host',
    ]),
  },
) {}

/** The token is decrypted: never send it to the renderer. */
export interface ForgeHostCredentials {
  readonly enabled: boolean
  readonly account: string | null
  readonly token: Redacted.Redacted<string> | null
  readonly email: string | null
}

export class SourceControlSettingsStore extends Context.Service<
  SourceControlSettingsStore,
  {
    readonly get: Effect.Effect<StoredSourceControlSettings>
    /** Renderer-safe: tokens are reported only as saved or not. */
    readonly view: Effect.Effect<SourceControlSettingsView>
    /** Persists atomically, then publishes on `changes`. On failure nothing changes. */
    readonly apply: (
      mutation: SourceControlSettingsMutation,
    ) => Effect.Effect<SourceControlSettingsView, SourceControlSettingsError>
    readonly changes: Stream.Stream<SourceControlSettingsView>
    readonly configuredHosts: Effect.Effect<Readonly<Record<string, ForgeKind>>>
    readonly credentials: (
      kind: ForgeKind,
      host: string,
    ) => Effect.Effect<ForgeHostCredentials, SourceControlSettingsError>
  }
>()('watchtower/core/SourceControlSettingsStore') {}
