import { overviewQuery } from '@/renderer/features/overview/overview-atoms'
import { useRemoteQuery } from '@/renderer/platform/hooks/use-remote-query'
import { useOverviewScope } from '@/renderer/platform/hooks/use-scope-store'
import { keyOfScope } from '@/renderer/platform/lib/query-keys'

export function useOverviewStore() {
  const scope = useOverviewScope()
  return useRemoteQuery(overviewQuery, scope, keyOfScope)
}
