import { optimizeQuery } from '@/renderer/features/optimize/optimize-atoms'
import { useRemoteQuery } from '@/renderer/platform/hooks/use-remote-query'
import { useScopeStore } from '@/renderer/platform/hooks/use-scope-store'
import { keyOfScope } from '@/renderer/platform/lib/query-keys'

export function useOptimizeStore() {
  const { scope, provider, setProvider, detectedProviders } = useScopeStore()
  const query = useRemoteQuery(optimizeQuery, scope, keyOfScope)
  return { ...query, scope, provider, setProvider, detectedProviders }
}
