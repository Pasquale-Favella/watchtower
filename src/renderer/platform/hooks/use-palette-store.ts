import { useAtomSet, useAtomValue } from '@effect/atom-react'

import { paletteOpenAtom, setPaletteOpenAtom, togglePaletteAtom } from '@/renderer/platform/atoms/palette-atoms.js'
import { refreshScanAtom } from '@/renderer/platform/atoms/scan-atoms.js'
import { resetSearchAtom, searchTextAtom } from '@/renderer/platform/atoms/search-atoms.js'
import { showErrorToast } from '@/renderer/platform/lib/error-toast.js'

const SCAN_TOAST_ID = 'scan:start'

export function usePaletteStore() {
  const open = useAtomValue(paletteOpenAtom)
  const setOpen = useAtomSet(setPaletteOpenAtom)
  const togglePalette = useAtomSet(togglePaletteAtom)
  const startScan = useAtomSet(refreshScanAtom, { mode: 'promise' })
  const searchText = useAtomValue(searchTextAtom)
  const setSearchText = useAtomSet(searchTextAtom)
  const resetSearch = useAtomSet(resetSearchAtom)

  // The splash shows a scan error, but the shell (where the palette and the shortcut live) does not: a scan the
  // damaged or rebuilding ledger refused is raised as a toast.
  const refreshScan = (value: undefined): void => {
    startScan(value).then(
      refusal => {
        if (refusal !== null) showErrorToast(SCAN_TOAST_ID, "Couldn't start the scan", refusal)
      },
      () => {
        // Any other failure is already in the scan state.
      },
    )
  }

  return { open, setOpen, togglePalette, refreshScan, searchText, setSearchText, resetSearch }
}
