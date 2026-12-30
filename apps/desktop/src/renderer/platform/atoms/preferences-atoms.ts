import * as Atom from 'effect/reactivity/Atom'
import * as AtomRegistry from 'effect/reactivity/AtomRegistry'
import * as Schema from 'effect/Schema'

import {
  decodePreferencesValue,
  defaultPreferences,
  type Preferences,
  PREFERENCES_STORAGE_KEY,
  preferencesSchema,
  type PreferenceStorage,
  readPreferences,
  writePreferences,
} from '@/renderer/platform/lib/preferences'

const decodePreferences = Schema.decodeUnknownResult(preferencesSchema)

export const preferencesAtom = Atom.keepAlive(
  Atom.make(defaultPreferences).pipe(
    Atom.withEquality<Preferences>(
      (current, next) =>
        current.theme === next.theme &&
        current.accent === next.accent &&
        current.reduceMotion === next.reduceMotion &&
        current.defaultPeriod === next.defaultPeriod &&
        current.workspaceOnboarded === next.workspaceOnboarded &&
        current.analyticsOnboarded === next.analyticsOnboarded &&
        current.designOnboarded === next.designOnboarded &&
        current.skillsFrequency === next.skillsFrequency &&
        current.skillsSpread === next.skillsSpread,
    ),
  ),
)

const preferenceStorageAtom = Atom.keepAlive(Atom.make<PreferenceStorage | undefined>(undefined))

export const setPreferencesAtom = Atom.writable(
  get => get(preferencesAtom),
  (context, update: Partial<Preferences>) => {
    const candidate = { ...context.get(preferencesAtom), ...update }
    const decoded = decodePreferences(candidate)
    if (decoded._tag === 'Failure') return

    context.set(preferencesAtom, decoded.success)
    const storage = context.get(preferenceStorageAtom)
    if (storage) writePreferences(storage, decoded.success)
  },
)

/** Also applies valid changes made in other windows. */
export function hydratePreferences(registry: AtomRegistry.AtomRegistry, storage: PreferenceStorage): () => void {
  registry.set(preferenceStorageAtom, storage)
  registry.set(preferencesAtom, readPreferences(storage))

  const clearStorage = (): void => {
    if (registry.get(preferenceStorageAtom) === storage) registry.set(preferenceStorageAtom, undefined)
  }
  try {
    const unsubscribe = storage.subscribe(value => {
      const next = decodePreferencesValue(value)
      if (next) registry.set(preferencesAtom, next)
    })
    return () => {
      unsubscribe()
      clearStorage()
    }
  } catch {
    return clearStorage
  }
}

export function updatePreferences(
  registry: AtomRegistry.AtomRegistry,
  storage: PreferenceStorage,
  update: Partial<Preferences>,
): void {
  const previousStorage = registry.get(preferenceStorageAtom)
  registry.set(preferenceStorageAtom, storage)
  try {
    registry.set(setPreferencesAtom, update)
  } finally {
    if (registry.get(preferenceStorageAtom) === storage) {
      registry.set(preferenceStorageAtom, previousStorage)
    }
  }
}

export { PREFERENCES_STORAGE_KEY }
