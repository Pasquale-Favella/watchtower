import { pullRequestsQuery } from '@/renderer/features/pull-requests/pull-requests-atoms'
import { useRemoteQuery } from '@/renderer/platform/hooks/use-remote-query'
import { useScopeStore } from '@/renderer/platform/hooks/use-scope-store'
import { keyOfScope } from '@/renderer/platform/lib/query-keys'

export function usePullRequestsStore() {
  const { scope, provider, setProvider, detectedProviders } = useScopeStore()
  const query = useRemoteQuery(pullRequestsQuery, scope, keyOfScope)
  return { ...query, provider, setProvider, detectedProviders }
}
