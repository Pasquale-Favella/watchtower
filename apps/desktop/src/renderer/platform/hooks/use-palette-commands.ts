import { useAtomSet, useAtomValue } from '@effect/atom-react'
import { useEffect } from 'react'

import {
  contributePaletteAtom,
  paletteContributionsAtom,
  paletteOpenAtom,
} from '@/renderer/platform/atoms/palette-atoms.js'
import { debouncedSearchTextAtom, searchTextAtom } from '@/renderer/platform/atoms/search-atoms.js'
import { type PaletteGroup, parsePaletteQuery } from '@/renderer/platform/lib/palette.js'

/**
 * Lists the groups in the command palette while the calling component is mounted. Call it from a component that renders
 * nothing, so reading the palette's query re-renders only that component. `source` is unique among mounted callers.
 */
export function usePaletteCommands(source: string, order: number, groups: readonly PaletteGroup[]): void {
  const contribute = useAtomSet(contributePaletteAtom)
  useEffect(() => {
    contribute({ source, contribution: { order, groups } })
  }, [contribute, source, order, groups])
  // Apart from the update above, so new groups replace the old ones without the source leaving the list in between.
  useEffect(() => () => contribute({ source, contribution: null }), [contribute, source])
}

export interface PaletteQuery {
  readonly open: boolean
  /** Without the prefix that keeps only actions. */
  readonly text: string
  readonly actionsOnly: boolean
  /** `text` once the user pauses. Run remote searches with it: their results are current when it equals `text`. */
  readonly settledText: string
}

export function usePaletteQuery(): PaletteQuery {
  const open = useAtomValue(paletteOpenAtom)
  const input = useAtomValue(searchTextAtom)
  const debounced = useAtomValue(debouncedSearchTextAtom)
  return { open, ...parsePaletteQuery(input), settledText: parsePaletteQuery(debounced).text }
}

export function usePaletteContributions() {
  return useAtomValue(paletteContributionsAtom)
}
