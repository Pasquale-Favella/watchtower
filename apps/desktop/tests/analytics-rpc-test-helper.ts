import { AnalyticsRpcGroup } from '@watchtower/shared/rpc/analytics'
import { AnalyticsRpcError } from '@watchtower/shared/rpc/errors'
import type { ComparePair, ComparePayload } from '@watchtower/shared/schemas/compare'
import type { ModelsPayload } from '@watchtower/shared/schemas/models'
import type { OptimizePayload } from '@watchtower/shared/schemas/optimize'
import type { OverviewPayload, OverviewScope } from '@watchtower/shared/schemas/overview'
import type { PullRequestsPayload } from '@watchtower/shared/schemas/pull-requests'
import type { SkillsPayload, SkillsThresholds } from '@watchtower/shared/schemas/skills'
import type { SpendPayload } from '@watchtower/shared/schemas/spend'
import type { SearchHit, SessionDetail, SessionRow } from '@watchtower/shared/schemas/views'
import type { YieldPayload } from '@watchtower/shared/schemas/yield'
import * as Effect from 'effect/Effect'
import * as Layer from 'effect/Layer'
import * as Atom from 'effect/reactivity/Atom'
import * as AtomRpc from 'effect/reactivity/AtomRpc'
import * as RpcTest from 'effect/rpc/RpcTest'

export interface AnalyticsRpcTestHandlers {
  readonly overview?: (scope: OverviewScope) => Promise<OverviewPayload | null>
  readonly compare?: (scope: OverviewScope, pair?: ComparePair, projectKey?: string) => Promise<ComparePayload | null>
  readonly sessionRows?: (scope: OverviewScope) => Promise<SessionRow[]>
  readonly session?: (request: {
    readonly sessionId: string
    readonly sourceId?: number
  }) => Promise<SessionDetail | null>
  readonly pullRequests?: (scope: OverviewScope) => Promise<PullRequestsPayload | null>
  readonly spend?: (scope: OverviewScope) => Promise<SpendPayload | null>
  readonly models?: (scope: OverviewScope) => Promise<ModelsPayload | null>
  readonly optimize?: (scope: OverviewScope) => Promise<OptimizePayload | null>
  readonly yield?: (scope: OverviewScope) => Promise<YieldPayload | null>
  readonly skills?: (scope: OverviewScope, thresholds?: SkillsThresholds) => Promise<SkillsPayload | null>
  readonly search?: (query: string) => Promise<SearchHit[]>
}

const unavailable = () => new AnalyticsRpcError({ code: 'unavailable', message: 'Analytics service unavailable' })
const fromPromise = <A>(run: () => Promise<A>) => Effect.tryPromise({ try: run, catch: unavailable })

export function makeAnalyticsRpcTestClient(
  runtime: Atom.RegistryRuntimeFactory,
  overrides: AnalyticsRpcTestHandlers = {},
) {
  const handlers = AnalyticsRpcGroup.toLayer(
    AnalyticsRpcGroup.of({
      'store:views': () => Effect.succeed(null),
      'store:projects': () => Effect.succeed([]),
      'store:sessions': () => Effect.succeed([]),
      'store:session': request => fromPromise(() => overrides.session?.(request) ?? Promise.resolve(null)),
      'store:analytics': () => Effect.succeed(null),
      'overview:query': ({ scope }) => fromPromise(() => overrides.overview?.(scope) ?? Promise.resolve(null)),
      'sessions:view': ({ scope }) => fromPromise(() => overrides.sessionRows?.(scope) ?? Promise.resolve([])),
      'pullRequests:view': ({ scope }) => fromPromise(() => overrides.pullRequests?.(scope) ?? Promise.resolve(null)),
      'spend:view': ({ scope }) => fromPromise(() => overrides.spend?.(scope) ?? Promise.resolve(null)),
      'models:view': ({ scope }) => fromPromise(() => overrides.models?.(scope) ?? Promise.resolve(null)),
      'compare:view': ({ scope, pair, projectKey }) =>
        fromPromise(
          () =>
            overrides.compare?.(scope, pair, ...(projectKey === undefined ? [] : [projectKey])) ??
            Promise.resolve(null),
        ),
      'optimize:view': ({ scope }) => fromPromise(() => overrides.optimize?.(scope) ?? Promise.resolve(null)),
      'optimize:yield': ({ scope }) => fromPromise(() => overrides.yield?.(scope) ?? Promise.resolve(null)),
      'skills:view': ({ scope, thresholds }) =>
        fromPromise(() => overrides.skills?.(scope, thresholds) ?? Promise.resolve(null)),
      'store:search': ({ query }) => fromPromise(() => overrides.search?.(query) ?? Promise.resolve([])),
    }),
  )
  return AtomRpc.Service<object>()('test/AnalyticsRpc', {
    group: AnalyticsRpcGroup,
    protocol: Layer.empty,
    runtime,
    makeEffect: RpcTest.makeClient(AnalyticsRpcGroup, { flatten: true }).pipe(Effect.provide(handlers)),
  })
}
