import { overviewSlot } from '@/renderer/features/overview/overview-atoms'
import { useRemote } from '@/renderer/platform/hooks/use-remote-query'
import { useOverviewScope } from '@/renderer/platform/hooks/use-scope-store'
import { keyOfScope } from '@/renderer/platform/lib/query-keys'
import { remoteNonNull } from '@/renderer/platform/lib/remote'

export function useOverviewStore() {
  const scope = useOverviewScope()
  return { overview: remoteNonNull(useRemote(overviewSlot, scope, undefined, keyOfScope)) }
}
