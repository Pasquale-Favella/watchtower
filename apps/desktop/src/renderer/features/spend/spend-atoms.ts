import type { AnalyticsCallError } from '@watchtower/shared/rpc/errors'
import type { OverviewScope } from '@watchtower/shared/schemas/overview'
import type { SpendPayload } from '@watchtower/shared/schemas/spend'
import type * as AsyncResult from 'effect/reactivity/AsyncResult'
import type * as Atom from 'effect/reactivity/Atom'
import type { RpcClientError } from 'effect/rpc/RpcClientError'

import { createRpcQuerySlot } from '@/renderer/platform/atoms/rpc-query'
import { ApplicationClient } from '@/renderer/platform/lib/application-rpc'
import { keyOfScope } from '@/renderer/platform/lib/query-keys'

type SpendQuery = (
  scope: OverviewScope,
  selectionId: string,
) => Atom.Atom<AsyncResult.AsyncResult<SpendPayload | null, AnalyticsCallError | RpcClientError>>

const applicationSpendQuery: SpendQuery = (scope, selectionId) =>
  ApplicationClient.query(
    'spend:view',
    { scope },
    { serializationKey: selectionId, reactivityKeys: ['ledger', 'pricing'] },
  )

export function createSpendAtoms(query: SpendQuery = applicationSpendQuery) {
  return {
    spendSlot: createRpcQuerySlot({
      key: keyOfScope,
      query,
    }),
  }
}

export const { spendSlot } = createSpendAtoms()
