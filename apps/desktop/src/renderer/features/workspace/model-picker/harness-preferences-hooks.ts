import { RegistryContext } from '@effect/atom-react'
import {
  type HarnessCustomModel,
  harnessInstanceModelPreferences,
  type HarnessSettingsMutation,
  type HarnessSettingsView,
} from '@watchtower/shared/schemas/harness-settings'
import { useCallback, useContext, useEffect, useMemo, useRef, useState } from 'react'

import {
  HARNESS_SETTINGS_REQUEST,
  type HarnessSettingsCommandResult,
  harnessSettingsSlot,
  updateHarnessSettings,
} from '@/renderer/features/harnesses/public'
import { useRemote } from '@/renderer/platform/hooks/use-remote-query'
import { showErrorToast } from '@/renderer/platform/lib/error-toast.js'
import { remoteData } from '@/renderer/platform/lib/remote.js'

import { toggleFavoriteModel } from './model-preferences.js'

export interface HarnessModelPreferences {
  readonly hidden: readonly string[]
  readonly favorites: readonly string[]
  /** Unlisted models follow in discovery order. */
  readonly order: readonly string[]
  /** Merged into the picker as custom entries. */
  readonly customModels: readonly HarnessCustomModel[]
}

const EMPTY: readonly never[] = []
export const EMPTY_HARNESS_MODEL_PREFERENCES: HarnessModelPreferences = {
  hidden: EMPTY,
  favorites: EMPTY,
  order: EMPTY,
  customModels: EMPTY,
}

/** Null while loading or unavailable. */
export function useHarnessSettingsView(): HarnessSettingsView | null {
  return remoteData(useRemote(harnessSettingsSlot, HARNESS_SETTINGS_REQUEST, undefined, () => 'harness-settings'))
}

/**
 * `instanceId` is a connection's `connectionInstanceId`; a kind's default instance has the kind as its id (ADR 0049).
 */
export function selectHarnessModelPreferences(
  settings: HarnessSettingsView | null,
  instanceId: string | null | undefined,
): HarnessModelPreferences {
  if (!settings || !instanceId) return EMPTY_HARNESS_MODEL_PREFERENCES
  const entry = Object.hasOwn(settings.instances, instanceId) ? settings.instances[instanceId] : undefined
  if (!entry?.config) return EMPTY_HARNESS_MODEL_PREFERENCES
  const { hidden, favorites, order, customModels } = harnessInstanceModelPreferences(entry)
  return { hidden, favorites, order, customModels }
}

export function useHarnessModelPreferences(instanceId: string | null | undefined): HarnessModelPreferences {
  const settings = useHarnessSettingsView()
  return useMemo(() => selectHarnessModelPreferences(settings, instanceId), [settings, instanceId])
}

type WriteSettings = (patch: HarnessSettingsMutation) => Promise<HarnessSettingsCommandResult>

/**
 * A star writes the whole favourites list, so overlapping writes would undo each other. Each toggle waits for the
 * previous write and starts from what it returned, because the settings view only refetches afterwards. Once the view
 * changes, it is the base again.
 */
export function createFavoriteToggler(input: {
  readonly write: WriteSettings
  readonly readView: () => HarnessSettingsView | null
}): (instanceId: string, slug: string) => Promise<HarnessSettingsCommandResult> {
  let queue: Promise<unknown> = Promise.resolve()
  let last: { readonly settings: HarnessSettingsView; readonly viewAtWrite: HarnessSettingsView | null } | null = null
  return (instanceId, slug) => {
    const run = queue.then(async () => {
      const view = input.readView()
      const base = last !== null && last.viewAtWrite === view ? last.settings : view
      const preferences = selectHarnessModelPreferences(base, instanceId)
      const result = await input.write({
        _tag: 'set-model-preferences',
        instanceId,
        ...toggleFavoriteModel(preferences, slug),
      })
      if (result.ok) last = { settings: result.settings, viewAtWrite: input.readView() }
      return result
    })
    queue = run.catch(() => undefined)
    return run
  }
}

/**
 * Settings > Providers shows the same favourites. `pending` is true while a write is in flight. Failures raise a toast.
 */
export function useToggleFavoriteModel(): {
  readonly toggle: (instanceId: string, slug: string) => void
  readonly pending: boolean
} {
  const registry = useContext(RegistryContext)
  const view = useHarnessSettingsView()
  // Each queued write reads the view when it starts, which is after this render.
  const viewRef = useRef(view)
  useEffect(() => {
    viewRef.current = view
  })
  const togglerRef = useRef<ReturnType<typeof createFavoriteToggler> | null>(null)
  const [pending, setPending] = useState(false)
  const toggle = useCallback(
    (instanceId: string, slug: string) => {
      if (togglerRef.current === null) {
        togglerRef.current = createFavoriteToggler({
          write: patch => updateHarnessSettings(registry, patch),
          readView: () => viewRef.current,
        })
      }
      setPending(true)
      void togglerRef
        .current(instanceId, slug)
        .then(result => {
          if (!result.ok) showErrorToast('harness-favorite-model', 'Could not update favorites', result.message)
        })
        .finally(() => setPending(false))
    },
    [registry],
  )
  return { toggle, pending }
}
