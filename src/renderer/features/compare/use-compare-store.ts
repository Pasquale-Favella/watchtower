import { useAtomSet, useAtomValue } from '@effect/atom-react'

import {
  compareRequestAtom,
  compareRequestKey,
  compareSelectionAtom,
  compareSlot,
  pairFromPayload,
} from '@/renderer/features/compare/compare-atoms'
import { useRemote } from '@/renderer/platform/hooks/use-remote-query'
import { useScopeStore } from '@/renderer/platform/hooks/use-scope-store'
import { remoteData, remoteNonNull } from '@/renderer/platform/lib/remote'

export function useCompareStore() {
  const { provider, setProvider, detectedProviders } = useScopeStore()
  const selectPair = useAtomSet(compareSelectionAtom)
  const request = useAtomValue(compareRequestAtom)
  const compare = remoteNonNull(useRemote(compareSlot, request, undefined, compareRequestKey))
  const pair = request.pair ?? pairFromPayload(remoteData(compare))

  return { compare, pair, selectPair, provider, setProvider, detectedProviders }
}
