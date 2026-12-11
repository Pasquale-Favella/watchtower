import { yieldSlot } from '@/renderer/features/optimize/optimize-atoms'
import { useRemote } from '@/renderer/platform/hooks/use-remote-query'
import { keyOfScope } from '@/renderer/platform/lib/query-keys'
import { remoteNonNull } from '@/renderer/platform/lib/remote'
import type { OverviewScope } from '@/shared/schemas/overview.js'

export function useDeliveryOutcomesStore(scope: OverviewScope) {
  return remoteNonNull(useRemote(yieldSlot, scope, undefined, keyOfScope))
}
