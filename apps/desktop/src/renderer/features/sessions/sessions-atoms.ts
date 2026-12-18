import type { AnalyticsCallError } from '@watchtower/shared/rpc/errors'
import type { OverviewScope } from '@watchtower/shared/schemas/overview'
import type { SessionDetail, SessionRow } from '@watchtower/shared/schemas/views'
import type * as AsyncResult from 'effect/reactivity/AsyncResult'
import type * as Atom from 'effect/reactivity/Atom'
import type { RpcClientError } from 'effect/rpc/RpcClientError'

import { createRpcQuerySlot } from '@/renderer/platform/atoms/rpc-query'
import { ApplicationClient } from '@/renderer/platform/lib/application-rpc'
import { keyOfScope } from '@/renderer/platform/lib/query-keys'
import { type SessionRequest, sessionRequestKey } from '@/renderer/platform/lib/query-keys'

type SessionRowsQuery = (
  scope: OverviewScope,
  selectionId: string,
) => Atom.Atom<AsyncResult.AsyncResult<SessionRow[], AnalyticsCallError | RpcClientError>>
type SessionDetailQuery = (
  request: SessionRequest,
  selectionId: string,
) => Atom.Atom<AsyncResult.AsyncResult<SessionDetail | null, AnalyticsCallError | RpcClientError>>

const applicationSessionRowsQuery: SessionRowsQuery = (scope, selectionId) =>
  ApplicationClient.query(
    'sessions:view',
    { scope },
    { serializationKey: selectionId, reactivityKeys: ['ledger', 'pricing'] },
  )
const applicationSessionDetailQuery: SessionDetailQuery = (request, selectionId) =>
  ApplicationClient.query('store:session', request, {
    serializationKey: selectionId,
    reactivityKeys: ['ledger', 'pricing'],
  })

export function createSessionsAtoms(
  sessionRowsQuery: SessionRowsQuery = applicationSessionRowsQuery,
  sessionDetailQuery: SessionDetailQuery = applicationSessionDetailQuery,
) {
  return {
    sessionSlot: createRpcQuerySlot({
      key: sessionRequestKey,
      query: sessionDetailQuery,
    }),
    sessionRowsSlot: createRpcQuerySlot({
      key: keyOfScope,
      query: sessionRowsQuery,
    }),
  }
}

export const { sessionRowsSlot, sessionSlot } = createSessionsAtoms()
