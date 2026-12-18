import { RegistryContext } from '@effect/atom-react'
import { useContext, useEffect } from 'react'

import { sessionSlot } from '@/renderer/features/sessions/sessions-atoms'
import { useNativeStore } from '@/renderer/platform/hooks/use-native-store'
import { useRemote } from '@/renderer/platform/hooks/use-remote-query'
import type { SessionRequest } from '@/renderer/platform/lib/query-keys'
import { sessionRequestKey } from '@/renderer/platform/lib/query-keys'
import { type RemoteError, remoteNonNull } from '@/renderer/platform/lib/remote'

const SESSION_NOT_FOUND: RemoteError = { kind: 'failed', message: 'Session not found.' }

export function useSessionStore(request: SessionRequest | null) {
  const session = remoteNonNull(useRemote(sessionSlot, request, undefined, sessionRequestKey), SESSION_NOT_FOUND)
  const { openExternal } = useNativeStore()
  const registry = useContext(RegistryContext)
  useEffect(() => () => registry.set(sessionSlot.resetAtom, undefined), [registry])
  return { session, openExternal }
}
