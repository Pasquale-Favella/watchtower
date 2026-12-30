import { useAtomSet, useAtomValue } from '@effect/atom-react'
import { useCallback } from 'react'

import {
  openSettingsPaneAtom,
  selectSettingsGroupAtom,
  selectSettingsPaneAtom,
  setSettingsOpenAtom,
  settingsDialogAtom,
} from '../atoms/settings-dialog-atoms.js'

export function useSettingsDialogStore() {
  const state = useAtomValue(settingsDialogAtom)
  const setOpen = useAtomSet(setSettingsOpenAtom)
  const selectGroup = useAtomSet(selectSettingsGroupAtom)
  const selectPane = useAtomSet(selectSettingsPaneAtom)
  const showSettingsPane = useAtomSet(openSettingsPaneAtom)
  const showSettings = useCallback(() => setOpen(true), [setOpen])
  return { ...state, setOpen, showSettings, showSettingsPane, selectGroup, selectPane }
}
