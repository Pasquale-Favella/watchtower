import { useAtomSet } from '@effect/atom-react'

import { modelsSlot } from '@/renderer/features/models/models-atoms'
import { removeAliasAtom, removeOverrideAtom } from '@/renderer/features/models/pricing-atoms'
import { useRemote } from '@/renderer/platform/hooks/use-remote-query'
import { useScopeStore } from '@/renderer/platform/hooks/use-scope-store'
import { keyOfScope } from '@/renderer/platform/lib/query-keys'
import { remoteNonNull } from '@/renderer/platform/lib/remote'

export function useModelsStore() {
  const { scope, provider, setProvider, detectedProviders } = useScopeStore()
  const models = remoteNonNull(useRemote(modelsSlot, scope, undefined, keyOfScope))
  const removeAlias = useAtomSet(removeAliasAtom, { mode: 'promise' })
  const removeOverride = useAtomSet(removeOverrideAtom, { mode: 'promise' })
  return { models, provider, setProvider, detectedProviders, removeAlias, removeOverride }
}
