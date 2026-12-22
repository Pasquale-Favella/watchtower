import type { HarnessInstanceId } from '@watchtower/shared/schemas/harness-drivers'
import type {
  HarnessInstanceEntry,
  HarnessSettingsMutation,
  HarnessSettingsView,
  StoredHarnessInstance,
  StoredHarnessSettings,
} from '@watchtower/shared/schemas/harness-settings'
import * as Context from 'effect/Context'
import type * as Effect from 'effect/Effect'
import * as Schema from 'effect/Schema'
import type * as Stream from 'effect/Stream'

export class HarnessSettingsError extends Schema.TaggedError<HarnessSettingsError>()('HarnessSettingsError', {
  code: Schema.Literals([
    'encryption-unavailable',
    'encryption-failed',
    'decryption-failed',
    /** A redacted secret was sent back for a value with no stored ciphertext. */
    'missing-secret',
    'invalid-settings',
    'persist-failed',
    /** The id is stored or belongs to a synthesized default instance. */
    'duplicate-instance',
    /** The id is neither stored nor a default instance. */
    'unknown-instance',
  ]),
}) {}

/** State before the removal. `instance` is undefined for a driver this build does not know. */
export interface HarnessInstanceRemoval {
  readonly instanceId: HarnessInstanceId
  readonly instance: StoredHarnessInstance | undefined
}

/**
 * Plaintext secrets leave only through `resolvedEnvironment` and `resolvedSecretConfig`, which only
 * spawn code may call.
 */
export interface HarnessSettingsStoreService {
  /** Secrets stay encrypted. Default instances that were never edited are absent. */
  readonly get: Effect.Effect<StoredHarnessSettings>
  /** Stored instances plus the synthesized defaults. */
  readonly instances: Effect.Effect<ReadonlyArray<HarnessInstanceEntry<StoredHarnessInstance>>>
  /** Renderer-safe. */
  readonly view: Effect.Effect<HarnessSettingsView>
  /** Persists atomically, then publishes on `changes`. On failure nothing changes. */
  readonly apply: (mutation: HarnessSettingsMutation) => Effect.Effect<HarnessSettingsView, HarnessSettingsError>
  /** Starts with the next change. */
  readonly changes: Stream.Stream<HarnessSettingsView>
  /**
   * Emitted after the removal is persisted, so drivers can release what they keep per instance.
   * Starts with the next removal.
   */
  readonly removals?: Stream.Stream<HarnessInstanceRemoval>
  /** The caller merges it after `scrubEnv`. Empty when the instance does not exist. */
  readonly resolvedEnvironment: (
    instanceId: HarnessInstanceId,
  ) => Effect.Effect<Readonly<Record<string, string>>, HarnessSettingsError>
  /** Decrypted secret config fields, such as `{ apiKey }`. */
  readonly resolvedSecretConfig: (
    instanceId: HarnessInstanceId,
  ) => Effect.Effect<Readonly<Record<string, string>>, HarnessSettingsError>
}

export class HarnessSettingsStore extends Context.Service<HarnessSettingsStore, HarnessSettingsStoreService>()(
  'watchtower/core/HarnessSettingsStore',
) {}
