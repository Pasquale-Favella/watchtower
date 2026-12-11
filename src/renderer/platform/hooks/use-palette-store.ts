import { useAtomSet, useAtomValue } from '@effect/atom-react'

import { paletteOpenAtom, setPaletteOpenAtom, togglePaletteAtom } from '@/renderer/platform/atoms/palette-atoms.js'
import { refreshScanAtom } from '@/renderer/platform/atoms/scan-atoms.js'
import { resetSearchAtom, searchTextAtom } from '@/renderer/platform/atoms/search-atoms.js'

export function usePaletteStore() {
  const open = useAtomValue(paletteOpenAtom)
  const setOpen = useAtomSet(setPaletteOpenAtom)
  const togglePalette = useAtomSet(togglePaletteAtom)
  const refreshScan = useAtomSet(refreshScanAtom)
  const searchText = useAtomValue(searchTextAtom)
  const setSearchText = useAtomSet(searchTextAtom)
  const resetSearch = useAtomSet(resetSearchAtom)

  return { open, setOpen, togglePalette, refreshScan, searchText, setSearchText, resetSearch }
}
