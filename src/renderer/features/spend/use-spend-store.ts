import { useRemoteQuery } from '@/renderer/platform/hooks/use-remote-query'
import { useScopeStore } from '@/renderer/platform/hooks/use-scope-store'
import { spendQuery } from '@/renderer/features/spend/spend-atoms'
import { keyOfScope } from '@/renderer/platform/lib/query-keys'

export function useSpendStore() {
  const { scope, provider, setProvider, detectedProviders } = useScopeStore()
  const query = useRemoteQuery(spendQuery, scope, keyOfScope)
  return { ...query, provider, setProvider, detectedProviders }
}
