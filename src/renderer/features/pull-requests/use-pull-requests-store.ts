import { pullRequestsSlot } from '@/renderer/features/pull-requests/pull-requests-atoms'
import { useRemote } from '@/renderer/platform/hooks/use-remote-query'
import { useScopeStore } from '@/renderer/platform/hooks/use-scope-store'
import { keyOfScope } from '@/renderer/platform/lib/query-keys'
import { remoteNonNull } from '@/renderer/platform/lib/remote'

export function usePullRequestsStore() {
  const { scope, provider, setProvider, detectedProviders } = useScopeStore()
  const pullRequests = remoteNonNull(useRemote(pullRequestsSlot, scope, undefined, keyOfScope))
  return { pullRequests, provider, setProvider, detectedProviders }
}
