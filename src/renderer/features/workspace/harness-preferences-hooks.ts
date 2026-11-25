import { RegistryContext } from '@effect/atom-react'
import { useCallback, useContext, useEffect, useMemo, useRef, useState } from 'react'

import {
  HARNESS_SETTINGS_REQUEST,
  type HarnessSettingsCommandResult,
  harnessSettingsQuery,
  updateHarnessSettings,
} from '@/renderer/features/settings/harness-settings-atoms'
import { useRemoteQuery } from '@/renderer/stores/hooks/use-remote-query'
import {
  HARNESS_KINDS,
  type HarnessCustomModel,
  harnessInstanceModelPreferences,
  type HarnessKind,
  type HarnessSettingsMutation,
  type HarnessSettingsView,
} from '@/shared/schemas/harness-settings.js'

import { showErrorToast } from './error-toast.js'
import { toggleFavoriteModel } from './model-picker/model-preferences.js'

export interface HarnessModelPreferences {
  readonly hidden: readonly string[]
  readonly favorites: readonly string[]
  /** Preferred order of model slugs; unlisted models follow in discovery order. */
  readonly order: readonly string[]
  /** User-added slugs, merged into the picker as custom entries. */
  readonly customModels: readonly HarnessCustomModel[]
}

const EMPTY: readonly never[] = []
export const EMPTY_HARNESS_MODEL_PREFERENCES: HarnessModelPreferences = {
  hidden: EMPTY,
  favorites: EMPTY,
  order: EMPTY,
  customModels: EMPTY,
}

/** Read-only Harness Settings view for the Workspace (null while loading or unavailable). */
export function useHarnessSettingsView(): HarnessSettingsView | null {
  return useRemoteQuery(harnessSettingsQuery, HARNESS_SETTINGS_REQUEST, () => 'harness-settings').data
}

/** Pure selector, exported for tests and non-hook callers. `kind` is a Harness kind (e.g. a connection's harnessKind). */
export function selectHarnessModelPreferences(
  settings: HarnessSettingsView | null,
  kind: string | null | undefined,
): HarnessModelPreferences {
  if (!settings || !kind) return EMPTY_HARNESS_MODEL_PREFERENCES
  // The kind's default instance (ADR 0049: its id equals the kind).
  const entry = Object.hasOwn(settings.instances, kind) ? settings.instances[kind] : undefined
  if (!entry?.config) return EMPTY_HARNESS_MODEL_PREFERENCES
  const { hidden, favorites, order, customModels } = harnessInstanceModelPreferences(entry)
  return { hidden, favorites, order, customModels }
}

/** Model hide/favourite/order/custom preferences of one Harness kind, for the model picker (S5). */
export function useHarnessModelPreferences(kind: string | null | undefined): HarnessModelPreferences {
  const settings = useHarnessSettingsView()
  return useMemo(() => selectHarnessModelPreferences(settings, kind), [settings, kind])
}

function isHarnessKind(kind: string | null | undefined): kind is HarnessKind {
  return kind != null && (HARNESS_KINDS as readonly string[]).includes(kind)
}

type WriteSettings = (patch: HarnessSettingsMutation) => Promise<HarnessSettingsCommandResult>

/**
 * Stars or un-stars models one at a time. A star writes the whole favourites list, so two writes in flight would each
 * start from the same old list and the later one would undo the earlier. Each toggle therefore waits for the previous
 * write and starts from what that write returned (the settings view only refetches afterwards); once the view itself
 * has changed, from a refetch or another window, the view is the base again.
 */
export function createFavoriteToggler(input: {
  readonly write: WriteSettings
  readonly readView: () => HarnessSettingsView | null
}): (kind: HarnessKind, slug: string) => Promise<HarnessSettingsCommandResult> {
  let queue: Promise<unknown> = Promise.resolve()
  let last: { readonly settings: HarnessSettingsView; readonly viewAtWrite: HarnessSettingsView | null } | null = null
  return (kind, slug) => {
    const run = queue.then(async () => {
      const view = input.readView()
      const base = last !== null && last.viewAtWrite === view ? last.settings : view
      const preferences = selectHarnessModelPreferences(base, kind)
      const result = await input.write({
        _tag: 'set-model-preferences',
        instanceId: kind,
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
 * Stars or un-stars a model of one Harness kind from the picker. Writes `set-model-preferences` through the Harness
 * Settings update command, so Settings > Providers shows the same favourites. Writes are serialized and `pending`
 * is true while one is in flight, so the picker disables its stars. Failures raise a toast.
 */
export function useToggleFavoriteModel(kind: string | null | undefined): {
  readonly toggle: (slug: string) => void
  readonly pending: boolean
} {
  const registry = useContext(RegistryContext)
  const view = useHarnessSettingsView()
  // The toggler reads the view when each queued write starts, which is after this render: it needs the latest one.
  const viewRef = useRef(view)
  useEffect(() => {
    viewRef.current = view
  })
  const togglerRef = useRef<ReturnType<typeof createFavoriteToggler> | null>(null)
  const [pending, setPending] = useState(false)
  const toggle = useCallback(
    (slug: string) => {
      if (!isHarnessKind(kind)) return
      togglerRef.current ??= createFavoriteToggler({
        write: patch => updateHarnessSettings(registry, patch),
        readView: () => viewRef.current,
      })
      setPending(true)
      void togglerRef
        .current(kind, slug)
        .then(result => {
          if (!result.ok) showErrorToast('harness-favorite-model', 'Could not update favorites', result.message)
        })
        .finally(() => setPending(false))
    },
    [kind, registry],
  )
  return { toggle, pending }
}
