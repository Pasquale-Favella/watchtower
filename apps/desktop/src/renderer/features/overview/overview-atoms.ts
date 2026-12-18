import type { AnalyticsCallError } from '@watchtower/shared/rpc/errors'
import type { OverviewPayload, OverviewScope } from '@watchtower/shared/schemas/overview'
import type * as AsyncResult from 'effect/reactivity/AsyncResult'
import type * as Atom from 'effect/reactivity/Atom'
import type { RpcClientError } from 'effect/rpc/RpcClientError'

import { createRpcQuerySlot } from '@/renderer/platform/atoms/rpc-query'
import { ApplicationClient } from '@/renderer/platform/lib/application-rpc'
import { keyOfScope } from '@/renderer/platform/lib/query-keys'

type OverviewQuery = (
  scope: OverviewScope,
  selectionId: string,
) => Atom.Atom<AsyncResult.AsyncResult<OverviewPayload | null, AnalyticsCallError | RpcClientError>>

const applicationOverviewQuery: OverviewQuery = (scope, selectionId) =>
  ApplicationClient.query(
    'overview:query',
    { scope },
    { serializationKey: selectionId, reactivityKeys: ['ledger', 'pricing'] },
  )

export function createOverviewAtoms(query: OverviewQuery = applicationOverviewQuery) {
  return {
    overviewSlot: createRpcQuerySlot({
      key: keyOfScope,
      query,
    }),
  }
}

export const { overviewSlot } = createOverviewAtoms()
