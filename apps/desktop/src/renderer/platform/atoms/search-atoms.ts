import type { AnalyticsCallError } from '@watchtower/shared/rpc/errors'
import type { OverviewScope } from '@watchtower/shared/schemas/overview'
import type { SearchHit } from '@watchtower/shared/schemas/views'
import type * as AsyncResult from 'effect/reactivity/AsyncResult'
import * as Atom from 'effect/reactivity/Atom'
import type { RpcClientError } from 'effect/rpc/RpcClientError'

import { createRpcQuerySlot } from '@/renderer/platform/atoms/rpc-query'
import { ApplicationClient } from '@/renderer/platform/lib/application-rpc'

export interface PaletteSearchRequest {
  readonly query: string
  /** Search is global, but the full visible Scope fences results between views. */
  readonly scope: OverviewScope
}

const scopeKey = (scope: OverviewScope): string => JSON.stringify(scope)
export const paletteSearchKey = (request: PaletteSearchRequest): string =>
  JSON.stringify([request.query, scopeKey(request.scope)])

type SearchQuery = (
  request: PaletteSearchRequest,
  selectionId: string,
) => Atom.Atom<AsyncResult.AsyncResult<SearchHit[], AnalyticsCallError | RpcClientError>>

const applicationSearchQuery: SearchQuery = (request, selectionId) =>
  ApplicationClient.query(
    'store:search',
    { query: request.query },
    { serializationKey: selectionId, reactivityKeys: ['ledger', 'pricing'] },
  )

export function createSearchAtoms(query: SearchQuery = applicationSearchQuery) {
  const searchTextAtom = Atom.keepAlive(Atom.make(''))
  const debouncedSearchTextAtom = Atom.debounce(searchTextAtom, 180)
  const searchSlot = createRpcQuerySlot({
    key: paletteSearchKey,
    query,
  })

  const resetSearchAtom = Atom.writable(
    get => get(searchSlot.requestAtom),
    context => {
      context.set(searchTextAtom, '')
      context.set(searchSlot.resetAtom, undefined)
    },
  )

  return { searchTextAtom, debouncedSearchTextAtom, searchSlot, resetSearchAtom }
}

export const { searchTextAtom, debouncedSearchTextAtom, searchSlot, resetSearchAtom } = createSearchAtoms()
