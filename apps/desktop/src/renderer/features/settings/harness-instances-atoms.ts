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

/** Stored instances plus synthesized defaults (ADR 0049). */
export function selectHarnessInstances(
  settings: HarnessSettingsView | null,
): ReadonlyArray<HarnessInstanceEntry<HarnessInstanceView>> | null {
  return settings ? listHarnessInstances(settings.instances) : null
}

/** Includes every default instance id, stored or not. */
export function harnessInstanceIdsInUse(settings: HarnessSettingsView | null): ReadonlySet<HarnessInstanceId> {
  return new Set<HarnessInstanceId>([...DEFAULT_INSTANCE_DRIVERS, ...Object.keys(settings?.instances ?? {})])
}

export const createHarnessInstance = (
  registry: AtomRegistry.AtomRegistry,
  instanceId: HarnessInstanceId,
  instance: HarnessInstanceConfig,
) => updateHarnessSettings(registry, { _tag: 'create', instanceId, instance })

/** Secrets sent back as `{ redacted: true }` keep their stored value. */
export const upsertHarnessInstance = (
  registry: AtomRegistry.AtomRegistry,
  instanceId: HarnessInstanceId,
  instance: HarnessInstanceConfig,
) => updateHarnessSettings(registry, { _tag: 'upsert', instanceId, instance })

/** A default instance is reset, not deleted. */
export const removeHarnessInstance = (registry: AtomRegistry.AtomRegistry, instanceId: HarnessInstanceId) =>
  updateHarnessSettings(registry, { _tag: 'remove', instanceId })
