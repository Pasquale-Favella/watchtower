import type { AnalyticsCallError } from '@watchtower/shared/rpc/errors'
import type { ComparePair, ComparePayload, CompareProject, CompareRequest } from '@watchtower/shared/schemas/compare'
import * as Effect from 'effect/Effect'
import * as Option from 'effect/Option'
import * as AsyncResult from 'effect/reactivity/AsyncResult'
import * as Atom from 'effect/reactivity/Atom'
import type { RpcClientError } from 'effect/rpc/RpcClientError'

import { createRpcQuerySlot } from '@/renderer/platform/atoms/rpc-query'
import { overviewScopeAtom } from '@/renderer/platform/atoms/scope-atoms'
import { ApplicationClient } from '@/renderer/platform/lib/application-rpc'

export function pairFromPayload(payload: ComparePayload | null): ComparePair | undefined {
  const report = payload?.report
  return report ? { modelA: report.modelA.model, modelB: report.modelB.model } : undefined
}

export const compareRequestKey = ({ scope, projectKey, pair }: CompareRequest): string =>
  JSON.stringify([scope, projectKey ?? null, pair ?? null])

/** Null while the shown pair stands; otherwise two distinct models. */
export function pairToSelect(
  models: ReadonlyArray<{ readonly model: string }> | undefined,
  pair: ComparePair | undefined,
): ComparePair | null {
  if (!models) return null
  const available = new Set(models.map(model => model.model))
  const firstOtherThan = (taken: string | undefined) => models.find(model => model.model !== taken)?.model
  const keptB = pair && available.has(pair.modelB) ? pair.modelB : undefined
  const nextA = pair && available.has(pair.modelA) ? pair.modelA : firstOtherThan(keptB)
  const nextB = keptB ?? firstOtherThan(nextA)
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
    request: CompareRequest,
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
          return yield* call(pair === undefined ? request : { ...request, pair })
        }),
      ),
    )
}

const applicationCompareQuery = createCompareQuery(ApplicationClient.runtime, request =>
  Effect.flatMap(ApplicationClient, client => client('compare:view', request)),
)

export function createCompareAtoms(query: CompareQuery = applicationCompareQuery) {
  const compareSlot = createRpcQuerySlot({
    key: compareRequestKey,
    query,
  })
  const compareSelectionAtom = Atom.keepAlive(Atom.make<ComparePair | undefined>(undefined))
  const selectedProjectAtom = Atom.keepAlive(Atom.make<CompareProject | null>(null))
  /** Kept whole, so its name survives a scope without it. Null compares all projects. */
  const compareProjectAtom = Atom.writable(
    get => get(selectedProjectAtom),
    (context, project: CompareProject | null) => {
      context.set(selectedProjectAtom, project)
      // A pick made among another project's models does not carry over.
      context.set(compareSelectionAtom, undefined)
    },
  )
  /** Corrected against the loaded models, without writing back to the pick. */
  const effectiveCompareSelectionAtom = Atom.readable(get => {
    const selection = get(compareSelectionAtom)
    const payload = Option.getOrNull(AsyncResult.value(get(compareSlot.resultAtom)))
    return pairToSelect(payload?.models, selection ?? pairFromPayload(payload)) ?? selection
  }).pipe(Atom.withEquality(samePair))
  /**
   * The previous payload is read without subscribing, so a payload arriving for the same scope and pick never
   * re-requests. It only seeds a request for the same project: another one starts from its own default pair.
   */
  const compareRequestAtom = Atom.readable((get): CompareRequest => {
    const scope = get(overviewScopeAtom)
    const projectKey = get(compareProjectAtom)?.key
    const shown =
      get.once(compareSlot.requestAtom)?.projectKey === projectKey
        ? pairFromPayload(Option.getOrNull(AsyncResult.value(get.once(compareSlot.resultAtom))))
        : undefined
    const pair = get(effectiveCompareSelectionAtom) ?? shown
    return {
      scope,
      ...(projectKey === undefined ? {} : { projectKey }),
      ...(pair === undefined ? {} : { pair }),
    }
  }).pipe(Atom.withEquality<CompareRequest>((a, b) => compareRequestKey(a) === compareRequestKey(b)))
  return { compareSlot, compareSelectionAtom, compareProjectAtom, compareRequestAtom }
}

export const { compareSlot, compareSelectionAtom, compareProjectAtom, compareRequestAtom } = createCompareAtoms()
