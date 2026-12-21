import type { AnalyticsCallError } from '@watchtower/shared/rpc/errors'
import type { ComparePair, ComparePayload } from '@watchtower/shared/schemas/compare'
import type { OverviewScope } from '@watchtower/shared/schemas/overview'
import * as Effect from 'effect/Effect'
import * as Option from 'effect/Option'
import * as AsyncResult from 'effect/reactivity/AsyncResult'
import * as Atom from 'effect/reactivity/Atom'
import type { RpcClientError } from 'effect/rpc/RpcClientError'

import { createRpcQuerySlot } from '@/renderer/platform/atoms/rpc-query'
import { overviewScopeAtom } from '@/renderer/platform/atoms/scope-atoms'
import { ApplicationClient } from '@/renderer/platform/lib/application-rpc'

export interface CompareRequest {
  readonly scope: OverviewScope
  readonly pair?: ComparePair
}

export function pairFromPayload(payload: ComparePayload | null): ComparePair | undefined {
  const report = payload?.report
  return report ? { modelA: report.modelA.model, modelB: report.modelB.model } : undefined
}

export const compareRequestKey = ({ scope, pair }: CompareRequest): string => JSON.stringify([scope, pair ?? null])

/** The pair to select when the shown one is missing or not among the loaded models; null while the shown pair stands. */
export function pairToSelect(
  models: ReadonlyArray<{ readonly model: string }> | undefined,
  pair: ComparePair | undefined,
): ComparePair | null {
  if (!models) return null
  const available = new Set(models.map(model => model.model))
  const nextA = pair?.modelA && available.has(pair.modelA) ? pair.modelA : (models[0]?.model ?? null)
  const nextB = pair?.modelB && available.has(pair.modelB) ? pair.modelB : (models[1]?.model ?? null)
  if (nextA && nextB && (nextA !== pair?.modelA || nextB !== pair?.modelB)) return { modelA: nextA, modelB: nextB }
  return null
}

const samePair = (a: ComparePair | undefined, b: ComparePair | undefined): boolean =>
  a === b || (a !== undefined && b !== undefined && a.modelA === b.modelA && a.modelB === b.modelB)

export type CompareQuery = (
  request: CompareRequest,
  selectionId: string,
) => Atom.Atom<AsyncResult.AsyncResult<ComparePayload | null, AnalyticsCallError | RpcClientError>>

export function createCompareQuery<Services>(
  runtime: Atom.AtomRuntime<Services, never>,
  call: (
    scope: OverviewScope,
    pair: ComparePair | undefined,
  ) => Effect.Effect<ComparePayload | null, AnalyticsCallError | RpcClientError, Services>,
): CompareQuery {
  return request =>
    runtime.factory.withReactivity(['ledger', 'pricing'])(
      runtime.atom<ComparePayload | null, AnalyticsCallError | RpcClientError>(get =>
        Effect.gen(function* () {
          const previous = Option.flatMap(
            get.self<AsyncResult.AsyncResult<ComparePayload | null, AnalyticsCallError | RpcClientError>>(),
            AsyncResult.value,
          )
          const pair = request.pair ?? pairFromPayload(Option.getOrNull(previous))
          return yield* call(request.scope, pair)
        }),
      ),
    )
}

const applicationCompareQuery = createCompareQuery(ApplicationClient.runtime, (scope, pair) =>
  Effect.flatMap(ApplicationClient, client => client('compare:view', pair === undefined ? { scope } : { scope, pair })),
)

export function createCompareAtoms(query: CompareQuery = applicationCompareQuery) {
  const compareSlot = createRpcQuerySlot({
    key: compareRequestKey,
    query,
  })
  /** What the user picked; undefined until they pick one. */
  const compareSelectionAtom = Atom.keepAlive(Atom.make<ComparePair | undefined>(undefined))
  /** The user's pick, corrected against the models the loaded payload offers. Nothing is written back to the pick. */
  const effectiveCompareSelectionAtom = Atom.readable(get => {
    const selection = get(compareSelectionAtom)
    const payload = Option.getOrNull(AsyncResult.value(get(compareSlot.resultAtom)))
    return pairToSelect(payload?.models, selection ?? pairFromPayload(payload)) ?? selection
  }).pipe(Atom.withEquality(samePair))
  /**
   * The request for the slot. The previous payload only seeds the pair when the scope changes or the pick does, so it
   * is read without subscribing: a payload arriving for the same scope and pick never re-requests it.
   */
  const compareRequestAtom = Atom.readable((get): CompareRequest => {
    const scope = get(overviewScopeAtom)
    const pair =
      get(effectiveCompareSelectionAtom) ??
      pairFromPayload(Option.getOrNull(AsyncResult.value(get.once(compareSlot.resultAtom))))
    return pair === undefined ? { scope } : { scope, pair }
  }).pipe(Atom.withEquality<CompareRequest>((a, b) => compareRequestKey(a) === compareRequestKey(b)))
  return { compareSlot, compareSelectionAtom, compareRequestAtom }
}

export const { compareSlot, compareSelectionAtom, compareRequestAtom } = createCompareAtoms()
