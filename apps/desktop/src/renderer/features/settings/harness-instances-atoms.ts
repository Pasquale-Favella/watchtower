import { DEFAULT_INSTANCE_DRIVERS, type HarnessInstanceId } from '@watchtower/shared/schemas/harness-drivers'
import {
  type HarnessInstanceConfig,
  type HarnessInstanceEntry,
  type HarnessInstanceView,
  type HarnessSettingsView,
  listHarnessInstances,
} from '@watchtower/shared/schemas/harness-settings'
import type * as AtomRegistry from 'effect/reactivity/AtomRegistry'

import { updateHarnessSettings } from '@/renderer/features/harnesses/public'

/** Every Harness Instance the Providers page lists: stored instances plus synthesized defaults (ADR 0049). */
export function selectHarnessInstances(
  settings: HarnessSettingsView | null,
): ReadonlyArray<HarnessInstanceEntry<HarnessInstanceView>> | null {
  return settings ? listHarnessInstances(settings.instances) : null
}

/** Ids that a new instance must not take: stored ids and every default instance id. */
export function harnessInstanceIdsInUse(settings: HarnessSettingsView | null): ReadonlySet<HarnessInstanceId> {
  return new Set<HarnessInstanceId>([...DEFAULT_INSTANCE_DRIVERS, ...Object.keys(settings?.instances ?? {})])
}

/** Creates an extra instance; fails with a fixed message when the id is taken. */
export const createHarnessInstance = (
  registry: AtomRegistry.AtomRegistry,
  instanceId: HarnessInstanceId,
  instance: HarnessInstanceConfig,
) => updateHarnessSettings(registry, { _tag: 'create', instanceId, instance })

/** Replaces a whole instance. Secrets sent back as `{ redacted: true }` keep their stored value. */
export const upsertHarnessInstance = (
  registry: AtomRegistry.AtomRegistry,
  instanceId: HarnessInstanceId,
  instance: HarnessInstanceConfig,
) => updateHarnessSettings(registry, { _tag: 'upsert', instanceId, instance })

/** Deletes an extra instance, or resets a default instance to its synthesized defaults. */
export const removeHarnessInstance = (registry: AtomRegistry.AtomRegistry, instanceId: HarnessInstanceId) =>
  updateHarnessSettings(registry, { _tag: 'remove', instanceId })
