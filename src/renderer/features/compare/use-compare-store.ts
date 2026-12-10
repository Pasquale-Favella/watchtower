import { useAtomSet, useAtomValue } from '@effect/atom-react'

import {
  compareQuery,
  compareRequestAtom,
  compareRequestKey,
  compareSelectionAtom,
  pairFromPayload,
} from '@/renderer/features/compare/compare-atoms'
import { useRemoteQuery } from '@/renderer/platform/hooks/use-remote-query'
import { useScopeStore } from '@/renderer/platform/hooks/use-scope-store'

export function useCompareStore() {
  const { provider, setProvider, detectedProviders } = useScopeStore()
  const selectPair = useAtomSet(compareSelectionAtom)
  const request = useAtomValue(compareRequestAtom)
  const { data: payload, error, status } = useRemoteQuery(compareQuery, request, compareRequestKey)
  const pair = request.pair ?? pairFromPayload(payload)

  return { payload, error, status, pair, selectPair, provider, setProvider, detectedProviders }
}
