import { RegistryContext, useAtomSet, useAtomValue } from '@effect/atom-react'
import { useCallback, useContext, useEffect } from 'react'

import { useSettingsDialogStore } from '@/renderer/features/settings/use-settings-dialog-store'
import { consumeProvidersFocus, providersFocusAtom } from '@/renderer/features/updates/harness-pill-atoms'
import type { HarnessKind } from '@/shared/schemas/harness-settings.js'

/** Settings dialog navigation to Settings > Workspace > Providers, optionally focused on one Harness. */
export function useOpenProvidersSettings(): (kind?: HarnessKind) => void {
  const { setOpen, selectGroup, selectPane } = useSettingsDialogStore()
  const setFocus = useAtomSet(providersFocusAtom)
  return useCallback(
    (kind?: HarnessKind) => {
      selectGroup('workspace')
      selectPane('harnesses')
      setFocus(kind ?? null)
      setOpen(true)
    },
    [selectGroup, selectPane, setFocus, setOpen],
  )
}

/**
 * The Providers pane's side of `useOpenProvidersSettings`: hands a requested Harness to `select` (once, then the
 * request is cleared). Also covers a request made before the pane mounted. `select` must be stable.
 */
export function useProvidersFocus(select: (kind: HarnessKind) => void): void {
  const registry = useContext(RegistryContext)
  const focus = useAtomValue(providersFocusAtom)
  useEffect(() => {
    if (focus !== null) consumeProvidersFocus(registry, select)
  }, [focus, registry, select])
}
