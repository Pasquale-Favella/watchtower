import type { AnalyticsCallError } from '@watchtower/shared/rpc/errors'
import type { OverviewScope } from '@watchtower/shared/schemas/overview'
import type { PullRequestsPayload } from '@watchtower/shared/schemas/pull-requests'
import type * as AsyncResult from 'effect/reactivity/AsyncResult'
import type * as Atom from 'effect/reactivity/Atom'
import type { RpcClientError } from 'effect/rpc/RpcClientError'

import { createRpcQuerySlot } from '@/renderer/platform/atoms/rpc-query'
import { ApplicationClient } from '@/renderer/platform/lib/application-rpc'
import { keyOfScope } from '@/renderer/platform/lib/query-keys'

type PullRequestsQuery = (
  scope: OverviewScope,
  selectionId: string,
) => Atom.Atom<AsyncResult.AsyncResult<PullRequestsPayload | null, AnalyticsCallError | RpcClientError>>

const applicationPullRequestsQuery: PullRequestsQuery = (scope, selectionId) =>
  ApplicationClient.query(
    'pullRequests:view',
    { scope },
    { serializationKey: selectionId, reactivityKeys: ['ledger', 'pricing'] },
  )

export function createPullRequestsAtoms(query: PullRequestsQuery = applicationPullRequestsQuery) {
  return {
    pullRequestsSlot: createRpcQuerySlot({
      key: keyOfScope,
      query,
    }),
  }
}

export const { pullRequestsSlot } = createPullRequestsAtoms()
