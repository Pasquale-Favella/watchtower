import { useRemote } from '@/renderer/platform/hooks/use-remote-query'
import { useScopeStore } from '@/renderer/platform/hooks/use-scope-store'
import { spendSlot } from '@/renderer/features/spend/spend-atoms'
import { keyOfScope } from '@/renderer/platform/lib/query-keys'
import { remoteNonNull } from '@/renderer/platform/lib/remote'

export function useSpendStore() {
  const { scope, provider, setProvider, detectedProviders } = useScopeStore()
  const spend = remoteNonNull(useRemote(spendSlot, scope, undefined, keyOfScope))
  return { spend, provider, setProvider, detectedProviders }
}
