import { useAtomValue } from '@effect/atom-react'
import { useEffect } from 'react'

import { preferencesAtom } from '@/renderer/platform/atoms/preferences-atoms'
import { PREFERS_DARK_QUERY, useMediaQuery } from '@/renderer/platform/hooks/use-media-query'
import { applyAppearance } from '@/renderer/platform/lib/appearance'

export function useAppearanceEffect(): void {
  const { theme, accent, reduceMotion } = useAtomValue(preferencesAtom)
  const prefersDark = useMediaQuery(PREFERS_DARK_QUERY)
  useEffect(() => {
    applyAppearance(document.documentElement, { theme, accent, reduceMotion }, prefersDark)
  }, [theme, accent, reduceMotion, prefersDark])
}
