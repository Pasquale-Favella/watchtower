import type { AnalyticsCallError } from '@watchtower/shared/rpc/errors'
import type { OptimizePayload } from '@watchtower/shared/schemas/optimize'
import type { OverviewScope } from '@watchtower/shared/schemas/overview'
import type { YieldPayload } from '@watchtower/shared/schemas/yield'
import type * as AsyncResult from 'effect/reactivity/AsyncResult'
import type * as Atom from 'effect/reactivity/Atom'
import type { RpcClientError } from 'effect/rpc/RpcClientError'

import { createRpcQuerySlot } from '@/renderer/platform/atoms/rpc-query'
import { ApplicationClient } from '@/renderer/platform/lib/application-rpc'
import { keyOfScope } from '@/renderer/platform/lib/query-keys'

type OptimizeQuery = (
  scope: OverviewScope,
  selectionId: string,
) => Atom.Atom<AsyncResult.AsyncResult<OptimizePayload | null, AnalyticsCallError | RpcClientError>>
type YieldQuery = (
  scope: OverviewScope,
  selectionId: string,
) => Atom.Atom<AsyncResult.AsyncResult<YieldPayload | null, AnalyticsCallError | RpcClientError>>

const applicationOptimizeQuery: OptimizeQuery = (scope, selectionId) =>
  ApplicationClient.query(
    'optimize:view',
    { scope },
    { serializationKey: selectionId, reactivityKeys: ['ledger', 'pricing'] },
  )
const applicationYieldQuery: YieldQuery = (scope, selectionId) =>
  ApplicationClient.query(
    'optimize:yield',
    { scope },
    { serializationKey: selectionId, reactivityKeys: ['ledger', 'pricing'] },
  )

export function createOptimizeAtoms(
  optimizeQuery: OptimizeQuery = applicationOptimizeQuery,
  yieldQuery: YieldQuery = applicationYieldQuery,
) {
  return {
    optimizeSlot: createRpcQuerySlot({
      key: keyOfScope,
      query: optimizeQuery,
    }),
    yieldSlot: createRpcQuerySlot({
      key: keyOfScope,
      query: yieldQuery,
    }),
  }
}

export const { optimizeSlot, yieldSlot } = createOptimizeAtoms()
