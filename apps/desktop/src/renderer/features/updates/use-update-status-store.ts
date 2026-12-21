import { useAtomSet, useAtomValue } from '@effect/atom-react'

import {
  canRequestUpdate,
  checkForUpdatesAtom,
  downloadUpdateAtom,
  installUpdateAtom,
  loadUpdateStatusAtom,
  selectUpdateActivity,
  selectUpdateCommandVisible,
  selectUpdateError,
  selectUpdateStatus,
  updatesMachineAtom,
} from './updates-atoms'

export function useSettingsUpdatesStore() {
  const machine = useAtomValue(updatesMachineAtom)
  return {
    status: selectUpdateStatus(machine),
    activity: selectUpdateActivity(machine),
    error: selectUpdateError(machine),
    loadFailed: machine.state === 'load-error',
    canCheck: canRequestUpdate(machine, 'check'),
    canDownload: canRequestUpdate(machine, 'download'),
    canInstall: canRequestUpdate(machine, 'install'),
    showDownload: selectUpdateCommandVisible(machine, 'download'),
    showInstall: selectUpdateCommandVisible(machine, 'install'),
    check: useAtomSet(checkForUpdatesAtom),
    download: useAtomSet(downloadUpdateAtom),
    install: useAtomSet(installUpdateAtom),
    load: useAtomSet(loadUpdateStatusAtom),
  }
}
