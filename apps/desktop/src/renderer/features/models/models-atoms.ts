import type { AnalyticsCallError } from '@watchtower/shared/rpc/errors'
import type { ModelsPayload } from '@watchtower/shared/schemas/models'
import type { OverviewScope } from '@watchtower/shared/schemas/overview'
import type * as AsyncResult from 'effect/reactivity/AsyncResult'
import type * as Atom from 'effect/reactivity/Atom'
import type { RpcClientError } from 'effect/rpc/RpcClientError'

import { createRpcQuerySlot } from '@/renderer/platform/atoms/rpc-query'
import { ApplicationClient } from '@/renderer/platform/lib/application-rpc'
import { keyOfScope } from '@/renderer/platform/lib/query-keys'

type ModelsQuery = (
  scope: OverviewScope,
  selectionId: string,
) => Atom.Atom<AsyncResult.AsyncResult<ModelsPayload | null, AnalyticsCallError | RpcClientError>>

const applicationModelsQuery: ModelsQuery = (scope, selectionId) =>
  ApplicationClient.query(
    'models:view',
    { scope },
    { serializationKey: selectionId, reactivityKeys: ['ledger', 'pricing'] },
  )

export function createModelsAtoms(query: ModelsQuery = applicationModelsQuery) {
  return {
    modelsSlot: createRpcQuerySlot({
      key: keyOfScope,
      query,
    }),
  }
}

export const { modelsSlot } = createModelsAtoms()
