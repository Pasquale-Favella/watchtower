import { sessionRowsSlot } from '@/renderer/features/sessions/sessions-atoms'
import { useRemote } from '@/renderer/platform/hooks/use-remote-query'
import { useScopeStore } from '@/renderer/platform/hooks/use-scope-store'
import { keyOfScope } from '@/renderer/platform/lib/query-keys'

export function useSessionsStore() {
  const { scope, provider, setProvider, detectedProviders } = useScopeStore()
  const sessions = useRemote(sessionRowsSlot, scope, undefined, keyOfScope)
  return { sessions, provider, setProvider, detectedProviders }
}
