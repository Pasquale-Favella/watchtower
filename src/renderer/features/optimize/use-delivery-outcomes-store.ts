import { yieldQuery } from '@/renderer/features/optimize/optimize-atoms'
import { useRemoteQuery } from '@/renderer/platform/hooks/use-remote-query'
import { keyOfScope } from '@/renderer/platform/lib/query-keys'
import type { OverviewScope } from '@/shared/schemas/overview.js'

export function useDeliveryOutcomesStore(scope: OverviewScope) {
  return useRemoteQuery(yieldQuery, scope, keyOfScope)
}
