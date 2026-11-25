import * as Context from 'effect/Context'
import type * as Effect from 'effect/Effect'
import * as Schema from 'effect/Schema'
import type * as Stream from 'effect/Stream'

import type {
  HarnessKind,
  HarnessSettingsPatch,
  HarnessSettingsView,
  StoredHarnessSettings,
} from '@/shared/schemas/harness-settings.js'

export class HarnessSettingsError extends Schema.TaggedError<HarnessSettingsError>()('HarnessSettingsError', {
  code: Schema.Literals([
    /** A sensitive variable was sent but the OS cannot encrypt. */
    'encryption-unavailable',
    'encryption-failed',
    'decryption-failed',
    /** A redacted sensitive value was sent back for a variable that has no stored secret. */
    'missing-secret',
    'invalid-settings',
    'persist-failed',
  ]),
}) {}

/** Main-owned Harness Settings (ADR 0048). Values of sensitive variables never leave main in plaintext
 *  except through `resolvedEnvironment`, which only spawn code may call. */
export interface HarnessSettingsStoreService {
  /** Stored settings (sensitive values still encrypted). */
  readonly get: Effect.Effect<StoredHarnessSettings>
  /** Renderer-safe view. */
  readonly view: Effect.Effect<HarnessSettingsView>
  /** Validates, persists atomically, then publishes on `changes`. On failure nothing changes. */
  readonly apply: (patch: HarnessSettingsPatch) => Effect.Effect<HarnessSettingsView, HarnessSettingsError>
  /** Each successfully applied change, as the renderer-safe view. Starts with the next change. */
  readonly changes: Stream.Stream<HarnessSettingsView>
  /** Decrypted variables for spawn, merged by the caller after `scrubEnv`. Empty when none are set. */
  readonly resolvedEnvironment: (
    kind: HarnessKind,
  ) => Effect.Effect<Readonly<Record<string, string>>, HarnessSettingsError>
}

export class HarnessSettingsStore extends Context.Service<HarnessSettingsStore, HarnessSettingsStoreService>()(
  'watchtower/core/HarnessSettingsStore',
) {}
