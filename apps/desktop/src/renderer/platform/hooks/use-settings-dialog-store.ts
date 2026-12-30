import { useAtomSet, useAtomValue } from '@effect/atom-react'
import { useCallback } from 'react'

import {
  selectSettingsGroupAtom,
  selectSettingsPaneAtom,
  setSettingsOpenAtom,
  settingsDialogAtom,
} from '../atoms/settings-dialog-atoms.js'
import type { SettingsGroup, SettingsPane } from '../lib/settings-dialog-navigation.js'

export function useSettingsDialogStore() {
  const state = useAtomValue(settingsDialogAtom)
  const setOpen = useAtomSet(setSettingsOpenAtom)
  const selectGroup = useAtomSet(selectSettingsGroupAtom)
  const selectPane = useAtomSet(selectSettingsPaneAtom)
  const showSettings = useCallback(() => setOpen(true), [setOpen])
  const showPane = useCallback(
    (group: SettingsGroup, pane: SettingsPane) => {
      selectGroup(group)
      selectPane(pane)
      setOpen(true)
    },
    [selectGroup, selectPane, setOpen],
  )
  return { ...state, setOpen, showSettings, showPane, selectGroup, selectPane }
}
