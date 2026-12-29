import { useAtom, useAtomSet, useAtomValue } from '@effect/atom-react'

import {
  compareProjectAtom,
  compareProjectsAtom,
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
  const [project, selectProject] = useAtom(compareProjectAtom)
  const projects = useAtomValue(compareProjectsAtom)
  const request = useAtomValue(compareRequestAtom)
  const compare = remoteNonNull(useRemote(compareSlot, request, undefined, compareRequestKey))
  // The server replaces a requested pair that its models do not cover.
  const pair = pairFromPayload(remoteData(compare)) ?? request.pair

  return { compare, pair, selectPair, projects, project, selectProject, provider, setProvider, detectedProviders }
}
