import { Rpc, RpcGroup } from 'effect/rpc'
import * as Schema from 'effect/Schema'

import { comparePairSchema, comparePayloadSchema } from '@/shared/schemas/compare.js'
import { modelsPayloadSchema } from '@/shared/schemas/models.js'
import { optimizePayloadSchema } from '@/shared/schemas/optimize.js'
import { overviewPayloadSchema, overviewScopeSchema } from '@/shared/schemas/overview.js'
import { pullRequestsPayloadSchema } from '@/shared/schemas/pull-requests.js'
import { skillsPayloadSchema, skillsThresholdsSchema } from '@/shared/schemas/skills.js'
import { spendPayloadSchema } from '@/shared/schemas/spend.js'
import {
  analyticalViewsSchema,
  dashboardViewsSchema,
  projectRowSchema,
  searchHitSchema,
  sessionDetailRequestSchema,
  sessionDetailSchema,
  sessionRowSchema,
} from '@/shared/schemas/views.js'
import { yieldPayloadSchema } from '@/shared/schemas/yield.js'
import { AnalyticsCallError } from '@/shared/rpc/errors.js'

const sessionListFilterSchema = Schema.Struct({
  project: Schema.optional(Schema.String),
  since: Schema.optional(Schema.String),
  until: Schema.optional(Schema.String),
})
const compareRequestSchema = Schema.Struct({
  scope: overviewScopeSchema,
  pair: Schema.optional(comparePairSchema),
})
const skillsRequestSchema = Schema.Struct({
  scope: overviewScopeSchema,
  thresholds: Schema.optional(skillsThresholdsSchema),
})
const scopeRequestSchema = Schema.Struct({ scope: overviewScopeSchema })
const queryRequestSchema = Schema.Struct({ query: Schema.String })

/** Renderer analytics calls, retaining the existing channel as each RPC tag. */
export const GetViews = Rpc.make('store:views', {
  success: Schema.NullOr(dashboardViewsSchema),
  error: AnalyticsCallError,
})
export const GetProjects = Rpc.make('store:projects', {
  success: Schema.mutable(Schema.Array(projectRowSchema)),
  error: AnalyticsCallError,
})
export const GetSessions = Rpc.make('store:sessions', {
  payload: { filter: Schema.optional(sessionListFilterSchema) },
  success: Schema.mutable(Schema.Array(sessionRowSchema)),
  error: AnalyticsCallError,
})
export const GetSession = Rpc.make('store:session', {
  payload: sessionDetailRequestSchema,
  success: Schema.NullOr(sessionDetailSchema),
  error: AnalyticsCallError,
})
export const GetAnalytics = Rpc.make('store:analytics', {
  success: Schema.NullOr(analyticalViewsSchema),
  error: AnalyticsCallError,
})
export const GetOverview = Rpc.make('overview:query', {
  payload: scopeRequestSchema,
  success: Schema.NullOr(overviewPayloadSchema),
  error: AnalyticsCallError,
})
export const GetSessionRows = Rpc.make('sessions:view', {
  payload: scopeRequestSchema,
  success: Schema.mutable(Schema.Array(sessionRowSchema)),
  error: AnalyticsCallError,
})
export const GetPullRequests = Rpc.make('pullRequests:view', {
  payload: scopeRequestSchema,
  success: Schema.NullOr(pullRequestsPayloadSchema),
  error: AnalyticsCallError,
})
export const GetSpend = Rpc.make('spend:view', {
  payload: scopeRequestSchema,
  success: Schema.NullOr(spendPayloadSchema),
  error: AnalyticsCallError,
})
export const GetModels = Rpc.make('models:view', {
  payload: scopeRequestSchema,
  success: Schema.NullOr(modelsPayloadSchema),
  error: AnalyticsCallError,
})
export const GetCompare = Rpc.make('compare:view', {
  payload: compareRequestSchema,
  success: Schema.NullOr(comparePayloadSchema),
  error: AnalyticsCallError,
})
export const GetOptimize = Rpc.make('optimize:view', {
  payload: scopeRequestSchema,
  success: Schema.NullOr(optimizePayloadSchema),
  error: AnalyticsCallError,
})
export const GetYield = Rpc.make('optimize:yield', {
  payload: scopeRequestSchema,
  success: Schema.NullOr(yieldPayloadSchema),
  error: AnalyticsCallError,
})
export const GetSkills = Rpc.make('skills:view', {
  payload: skillsRequestSchema,
  success: Schema.NullOr(skillsPayloadSchema),
  error: AnalyticsCallError,
})
export const Search = Rpc.make('store:search', {
  payload: queryRequestSchema,
  success: Schema.mutable(Schema.Array(searchHitSchema)),
  error: AnalyticsCallError,
})

export const AnalyticsRpcGroup = RpcGroup.make(
  GetViews,
  GetProjects,
  GetSessions,
  GetSession,
  GetAnalytics,
  GetOverview,
  GetSessionRows,
  GetPullRequests,
  GetSpend,
  GetModels,
  GetCompare,
  GetOptimize,
  GetYield,
  GetSkills,
  Search,
)
