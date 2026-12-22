import { RegistryContext, useAtomSet, useAtomValue } from '@effect/atom-react'
import type { HarnessKind } from '@watchtower/shared/schemas/harness-settings'
import { useCallback, useContext, useEffect } from 'react'

import { consumeProvidersFocus, providersFocusAtom } from '@/renderer/features/updates/harness-update-notice-atoms'
import { useSettingsDialogStore } from '@/renderer/platform/hooks/use-settings-dialog-store'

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

/** Also covers a request made before the pane mounted. `select` must be stable. */
export function useProvidersFocus(select: (kind: HarnessKind) => void): void {
  const registry = useContext(RegistryContext)
  const focus = useAtomValue(providersFocusAtom)
  useEffect(() => {
    if (focus !== null) consumeProvidersFocus(registry, select)
  }, [focus, registry, select])
}
