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
    /** A secret was sent but the OS cannot encrypt. */
    'encryption-unavailable',
    'encryption-failed',
    'decryption-failed',
    /** A redacted secret was sent back for a value that has no stored ciphertext. */
    'missing-secret',
    'invalid-settings',
    'persist-failed',
    /** `create` named an id that is stored or is a synthesized default instance. */
    'duplicate-instance',
    /** A patch or `remove` named an id that is neither stored nor a default instance. */
    'unknown-instance',
  ]),
}) {}

/** An instance a `remove` mutation deleted or reset to its default, as it was before the removal. `instance` is
 *  undefined for an entry of a driver this build does not know. */
export interface HarnessInstanceRemoval {
  readonly instanceId: HarnessInstanceId
  readonly instance: StoredHarnessInstance | undefined
}

/** Main-owned Harness Settings (ADR 0048, ADR 0049). Secrets never leave main in plaintext except through
 *  `resolvedEnvironment` and `resolvedSecretConfig`, which only spawn code may call. */
export interface HarnessSettingsStoreService {
  /** Stored settings (secrets still encrypted). Default instances that were never edited are absent. */
  readonly get: Effect.Effect<StoredHarnessSettings>
  /** Stored instances plus the synthesized default instances (`listHarnessInstances`). */
  readonly instances: Effect.Effect<ReadonlyArray<HarnessInstanceEntry<StoredHarnessInstance>>>
  /** Renderer-safe view. */
  readonly view: Effect.Effect<HarnessSettingsView>
  /** Validates, persists atomically, then publishes on `changes`. On failure nothing changes. */
  readonly apply: (mutation: HarnessSettingsMutation) => Effect.Effect<HarnessSettingsView, HarnessSettingsError>
  /** Each successfully applied change, as the renderer-safe view. Starts with the next change. */
  readonly changes: Stream.Stream<HarnessSettingsView>
  /** Each applied `remove`, after it is persisted, so drivers can release what they keep per instance. Starts with
   *  the next removal. */
  readonly removals?: Stream.Stream<HarnessInstanceRemoval>
  /** Decrypted variables of one instance for spawn, merged by the caller after `scrubEnv`. Empty when none are
   *  set or the instance does not exist. */
  readonly resolvedEnvironment: (
    instanceId: HarnessInstanceId,
  ) => Effect.Effect<Readonly<Record<string, string>>, HarnessSettingsError>
  /** Decrypted secret config fields of one instance (e.g. `{ apiKey }`) for spawn. Empty when none are set. */
  readonly resolvedSecretConfig: (
    instanceId: HarnessInstanceId,
  ) => Effect.Effect<Readonly<Record<string, string>>, HarnessSettingsError>
}

export class HarnessSettingsStore extends Context.Service<HarnessSettingsStore, HarnessSettingsStoreService>()(
  'watchtower/core/HarnessSettingsStore',
) {}
