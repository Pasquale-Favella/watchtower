import { useAtomSet } from '@effect/atom-react'

import { modelsQuery } from '@/renderer/features/models/models-atoms'
import { removeAliasAtom, removeOverrideAtom } from '@/renderer/features/models/pricing-atoms'
import { useRemoteQuery } from '@/renderer/platform/hooks/use-remote-query'
import { useScopeStore } from '@/renderer/platform/hooks/use-scope-store'
import { keyOfScope } from '@/renderer/platform/lib/query-keys'

export function useModelsStore() {
  const { scope, provider, setProvider, detectedProviders } = useScopeStore()
  const query = useRemoteQuery(modelsQuery, scope, keyOfScope)
  const removeAlias = useAtomSet(removeAliasAtom, { mode: 'promise' })
  const removeOverride = useAtomSet(removeOverrideAtom, { mode: 'promise' })
  return { ...query, provider, setProvider, detectedProviders, removeAlias, removeOverride }
}
