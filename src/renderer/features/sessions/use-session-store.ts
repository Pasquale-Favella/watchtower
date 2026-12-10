import { RegistryContext } from '@effect/atom-react'
import { useContext, useEffect } from 'react'

import { sessionQuery } from '@/renderer/features/sessions/sessions-atoms'
import { useNativeStore } from '@/renderer/platform/hooks/use-native-store'
import { useRemoteQuery } from '@/renderer/platform/hooks/use-remote-query'
import type { SessionRequest } from '@/renderer/platform/lib/query-keys'
import { sessionRequestKey } from '@/renderer/platform/lib/query-keys'

export function useSessionStore(request: SessionRequest | null) {
  const query = useRemoteQuery(sessionQuery, request, sessionRequestKey)
  const { openExternal } = useNativeStore()
  const registry = useContext(RegistryContext)
  useEffect(() => () => registry.set(sessionQuery.resetAtom, undefined), [registry])
  return { ...query, openExternal }
}
