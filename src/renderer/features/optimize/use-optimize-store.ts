import { optimizeSlot } from '@/renderer/features/optimize/optimize-atoms'
import { useRemote } from '@/renderer/platform/hooks/use-remote-query'
import { useScopeStore } from '@/renderer/platform/hooks/use-scope-store'
import { keyOfScope } from '@/renderer/platform/lib/query-keys'
import { remoteNonNull } from '@/renderer/platform/lib/remote'

export function useOptimizeStore() {
  const { scope, provider, setProvider, detectedProviders } = useScopeStore()
  const optimize = remoteNonNull(useRemote(optimizeSlot, scope, undefined, keyOfScope))
  return { optimize, scope, provider, setProvider, detectedProviders }
}
