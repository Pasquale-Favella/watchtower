import { useAtomValue } from '@effect/atom-react'
import type { OverviewScope } from '@watchtower/shared/schemas/overview'
import { useMemo } from 'react'

import { overviewScopeAtom } from '@/renderer/platform/atoms/scope-atoms.js'
import { debouncedSearchTextAtom, paletteSearchKey, searchSlot } from '@/renderer/platform/atoms/search-atoms.js'
import { useRemote } from '@/renderer/platform/hooks/use-remote-query.js'

export function paletteSearchRequest(open: boolean, input: string, debounced: string, scope: OverviewScope) {
  const query = input.trim()
  const settledQuery = debounced.trim()
  return open && query.length > 0 && query === settledQuery ? { query, scope } : null
}

/** Activates session search only for an open palette and a settled input. */
export function usePaletteSearch(open: boolean, input: string) {
  const debounced = useAtomValue(debouncedSearchTextAtom)
  const scope = useAtomValue(overviewScopeAtom)
  const request = useMemo(() => paletteSearchRequest(open, input, debounced, scope), [open, input, debounced, scope])
  return { remote: useRemote(searchSlot, request, undefined, paletteSearchKey), active: request !== null }
}
