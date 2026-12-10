import { sessionRowsQuery } from '@/renderer/features/sessions/sessions-atoms'
import { useRemoteQuery } from '@/renderer/platform/hooks/use-remote-query'
import { useScopeStore } from '@/renderer/platform/hooks/use-scope-store'
import { keyOfScope } from '@/renderer/platform/lib/query-keys'

export function useSessionsStore() {
  const { scope, provider, setProvider, detectedProviders } = useScopeStore()
  const query = useRemoteQuery(sessionRowsQuery, scope, keyOfScope)
  return { ...query, provider, setProvider, detectedProviders }
}
