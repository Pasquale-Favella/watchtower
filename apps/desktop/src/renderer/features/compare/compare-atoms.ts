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
    const pair = get(compareSelectionAtom) ?? shown
    return {
      scope,
      ...(projectKey === undefined ? {} : { projectKey }),
      ...(pair === undefined ? {} : { pair }),
    }
  }).pipe(Atom.withEquality<CompareRequest>((a, b) => compareRequestKey(a) === compareRequestKey(b)))
  /** The last loaded list stays on offer while another request loads or after it fails. */
  const compareProjectsAtom = Atom.keepAlive(
    Atom.readable((get): readonly CompareProject[] => {
      const payload = Option.getOrNull(AsyncResult.value(get(compareSlot.resultAtom)))
      return payload?.projects ?? Option.getOrElse(get.self<readonly CompareProject[]>(), () => [])
    }),
  )
  return { compareSlot, compareSelectionAtom, compareProjectAtom, compareProjectsAtom, compareRequestAtom }
}

export const { compareSlot, compareSelectionAtom, compareProjectAtom, compareProjectsAtom, compareRequestAtom } =
  createCompareAtoms()
