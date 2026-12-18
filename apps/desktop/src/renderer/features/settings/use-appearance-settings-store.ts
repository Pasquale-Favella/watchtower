import { useAtomSet, useAtomValue } from '@effect/atom-react'

import { preferencesAtom, setPreferencesAtom } from '@/renderer/platform/atoms/preferences-atoms'
import {
  PREFERS_DARK_QUERY,
  PREFERS_REDUCED_MOTION_QUERY,
  useMediaQuery,
} from '@/renderer/platform/hooks/use-media-query'
import type { Appearance } from '@/renderer/platform/lib/appearance'
import { defaultPreferences } from '@/renderer/platform/lib/preferences'
import { themeIsDark } from '@/renderer/platform/lib/shell'

const DEFAULT_APPEARANCE: Appearance = {
  theme: defaultPreferences.theme,
  accent: defaultPreferences.accent,
  reduceMotion: defaultPreferences.reduceMotion,
}

/** Settings › General › Appearance: the persisted appearance preferences plus the OS signals the pane explains. */
export function useAppearanceSettingsStore() {
  const { theme, accent, reduceMotion } = useAtomValue(preferencesAtom)
  const setPreferences = useAtomSet(setPreferencesAtom)
  const systemDark = useMediaQuery(PREFERS_DARK_QUERY)
  const systemReducedMotion = useMediaQuery(PREFERS_REDUCED_MOTION_QUERY)
  return {
    appearance: { theme, accent, reduceMotion } satisfies Appearance,
    /** Whether the app is rendering dark right now, after following the OS for `system`. */
    dark: themeIsDark(theme, systemDark),
    systemDark,
    systemReducedMotion,
    isDefault:
      theme === DEFAULT_APPEARANCE.theme &&
      accent === DEFAULT_APPEARANCE.accent &&
      reduceMotion === DEFAULT_APPEARANCE.reduceMotion,
    setAppearance: (update: Partial<Appearance>) => setPreferences(update),
    resetAppearance: () => setPreferences(DEFAULT_APPEARANCE),
  }
}
