import type { LedgerCallRow, LedgerSessionRow, LedgerTurnRow } from '@watchtower/shared/schemas/ledger'

import type { LedgerQuerySnapshot } from '../../application/queries/ledger-query-snapshot.js'
import type {
  ClassifiedTurn,
  DateRange,
  ParsedApiCall,
  ProjectSummary,
  SessionSummary,
  TaskCategory,
  TokenUsage,
} from '../../domain/observations/types.js'
import { getShortModelName } from '../../domain/pricing/model-names.js'
import {
  calculateRepricedCostResult,
  getModelCosts,
  type PricingCatalogue,
  type PricingConfigLookup,
  resolveModelNameAlias,
} from '../../domain/pricing/pricing-calculation.js'
import { canonicalSessionProject } from '../../domain/sessions/canonical-session-project.js'
import { type SessionRow, sessionRowFromSummary } from '../../domain/sessions/session-row.js'
import {
  buildSpawnPrSets,
  extractPrUrlsFromProviderCall,
  orphanProviderOf,
} from '../../ingestion/normalization/parser-calculations.js'
import type { LedgerCallFactsRow } from './read-projections.js'

/**
 * Nothing here is written back or materialized, so a pricing or alias change needs no rescan (ADR
 * 0002).
 */

export const DEFAULT_RANGE_DAYS = 30

export type ScopedCall = LedgerCallFactsRow &
  Partial<Pick<LedgerCallRow, 'interrupted' | 'userModified' | 'toolErrors' | 'editFailed'>> & {
    resolvedModel: string
    displayCostUSD: number
  }

export interface LedgerScope {
  sessions: LedgerSessionRow[]
  turns: LedgerTurnRow[]
  calls: ScopedCall[]
}

export type AggregateScope = {
  range: DateRange
  provider?: string
}

export function defaultRange(end: Date = new Date(), days: number = DEFAULT_RANGE_DAYS): DateRange {
  const start = new Date(end.getTime() - days * 86_400_000)
  return { start, end }
}

/**
 * Every view must price calls this way (see `resolveCallCost` in the Models view) or their totals
 * stop reconciling: override on the aliased model, then alias target rates, then stored cost.
 */
function resolveDisplayCost(
  call: LedgerCallFactsRow,
  resolvedModel: string,
  pricingConfig: PricingConfigLookup,
  catalogue: PricingCatalogue,
): { cost: number; priced: boolean } {
  return calculateRepricedCostResult(catalogue, pricingConfig, {
    model: call.model,
    effectiveModel: resolvedModel,
    inputTokens: call.inputTokens,
    outputTokens: call.outputTokens,
    cacheWriteTokens: call.cacheCreationInputTokens,
    cacheReadTokens: Math.max(call.cacheReadInputTokens, call.cachedInputTokens),
    webSearchRequests: call.webSearchRequests,
    speed: call.speed,
    recordedCost: call.baseCostUSD,
  })
}

export type LedgerScopeResult = { scope: LedgerScope; unpricedModels: readonly string[] }

export function queryScopeFromSnapshotResult(snapshot: LedgerQuerySnapshot, scope: AggregateScope): LedgerScopeResult {
  const providerBySource = new Map<number, string>()
  for (const source of snapshot.sources) providerBySource.set(source.id, source.provider)

  const providerFilter = scope.provider
  const keepSource = (sourceId: number): boolean => {
    if (!providerFilter) return true
    return providerBySource.get(sourceId) === providerFilter
  }

  const sessions = snapshot.sessions.filter(s => keepSource(s.sourceId))
  const turns = snapshot.turns.filter(t => keepSource(t.sourceId))
  const calls: ScopedCall[] = []
  const unpricedModels = new Set<string>()
  if (snapshot.lifetimeModels) {
    for (const { sourceId, model } of snapshot.lifetimeModels) {
      if (!keepSource(sourceId)) continue
      const resolvedModel = snapshot.pricing.resolveAlias(model)
      if (resolvedModel === model) continue
      if (snapshot.pricing.findOverride(resolvedModel)) continue
      if (getModelCosts(snapshot.catalogue, resolvedModel)) continue
      unpricedModels.add(resolvedModel)
    }
  }
  for (const call of snapshot.calls) {
    if (!keepSource(call.sourceId)) continue
    const resolvedModel = snapshot.pricing.resolveAlias(call.model)
    const displayCost = resolveDisplayCost(call, resolvedModel, snapshot.pricing, snapshot.catalogue)
    if (!snapshot.lifetimeModels && !displayCost.priced) unpricedModels.add(resolvedModel)
    calls.push({
      ...call,
      resolvedModel,
      displayCostUSD: displayCost.cost,
    })
  }

  return { scope: { sessions, turns, calls }, unpricedModels: [...unpricedModels] }
}

export function queryScopeFromSnapshot(snapshot: LedgerQuerySnapshot, scope: AggregateScope): LedgerScope {
  return queryScopeFromSnapshotResult(snapshot, scope).scope
}

function turnInRange(firstCallTs: string | undefined, range: DateRange): boolean {
  if (!firstCallTs) return false
  const ts = new Date(firstCallTs).getTime()
  if (Number.isNaN(ts)) return false
  return ts >= range.start.getTime() && ts <= range.end.getTime()
}

function reconstructCall(row: ScopedCall): ParsedApiCall {
  const usage: TokenUsage = {
    inputTokens: row.inputTokens,
    outputTokens: row.outputTokens,
    cacheCreationInputTokens: row.cacheCreationInputTokens,
    cacheReadInputTokens: row.cacheReadInputTokens,
    cachedInputTokens: row.cachedInputTokens,
    reasoningTokens: row.reasoningTokens,
    webSearchRequests: row.webSearchRequests,
  }
  const call: ParsedApiCall = {
    provider: row.provider,
    model: row.resolvedModel,
    usage,
    costUSD: row.displayCostUSD,
    tools: row.tools,
    mcpTools: row.mcpTools,
    skills: row.skills,
    subagentTypes: row.subagentTypes,
    hasAgentSpawn: row.tools.includes('Agent'),
    hasPlanMode: row.tools.includes('EnterPlanMode'),
    speed: row.speed,
    timestamp: row.timestamp,
    bashCommands: row.bashCommands,
    deduplicationKey: row.dedupKey ?? '',
    // The parser emits these keys as explicit undefined at zero; tests compare the two shapes.
    isEstimated: row.isEstimated ? true : undefined,
    cacheCreationOneHourTokens: row.cacheCreationOneHourTokens > 0 ? row.cacheCreationOneHourTokens : undefined,
    toolSequence: row.toolSequence.length > 0 ? row.toolSequence : undefined,
  }
  if (row.interrupted) call.interrupted = true
  if (row.userModified) call.userModified = true
  if (row.toolErrors) call.toolErrors = row.toolErrors
  if (row.editFailed) call.editFailed = row.editFailed
  if (row.resolvedModel !== row.model) call.rawModel = row.model
  if (row.savingsUSD > 0) {
    call.savingsUSD = row.savingsUSD
    call.savingsBaselineModel = row.savingsBaselineModel ?? undefined
    call.isLocalSavings = true
  }
  return call
}

function reconstructTurn(row: LedgerTurnRow, calls: ParsedApiCall[]): ClassifiedTurn {
  const turn: ClassifiedTurn = {
    userMessage: row.userMessage,
    assistantCalls: calls,
    timestamp: row.timestamp,
    sessionId: row.sessionId,
    category: row.category as TaskCategory,
    retries: row.retries,
    hasEdits: row.hasEdits === 1,
  }
  if (row.gitBranch) turn.gitBranch = row.gitBranch
  // Ledger rows written before PR capture have no refs: re-extract them without a re-parse.
  const prRefs =
    row.prRefs.length > 0
      ? row.prRefs
      : extractPrUrlsFromProviderCall({
          userMessage: row.userMessage,
          bashCommands: calls.flatMap(c => c.bashCommands ?? []),
          toolSequence: calls.flatMap(c => c.toolSequence ?? []),
        })
  if (prRefs.length > 0) turn.prRefs = prRefs
  if (row.spawnToolUseIds.length > 0) turn.spawnToolUseIds = row.spawnToolUseIds
  if (row.subCategory) turn.subCategory = row.subCategory
  return turn
}

function recomputeRangeStartPrRefs(fullTurns: ClassifiedTurn[], sliceStartMs: number): string[] | undefined {
  let current: string[] | undefined
  let bestMs = -Infinity
  let bestKey = ''
  for (const turn of fullTurns) {
    if (!turn.prRefs?.length) continue
    const ts = turn.assistantCalls[0]?.timestamp
    if (!ts) continue
    const tMs = new Date(ts).getTime()
    if (Number.isNaN(tMs) || tMs >= sliceStartMs) continue
    const key = [...turn.prRefs].sort().join(',')
    if (tMs > bestMs || (tMs === bestMs && key > bestKey)) {
      bestMs = tMs
      bestKey = key
      current = turn.prRefs
    }
  }
  return current
}

function emptyTokens(): TokenUsage {
  return {
    inputTokens: 0,
    outputTokens: 0,
    cacheCreationInputTokens: 0,
    cacheReadInputTokens: 0,
    cachedInputTokens: 0,
    reasoningTokens: 0,
    webSearchRequests: 0,
  }
}

/**
 * `fullTurns` must be the whole session: carry-forward and range-start seeding need turns outside
 * the range.
 */
export function assembleSession(
  session: LedgerSessionRow,
  fullTurns: ClassifiedTurn[],
  range: DateRange,
  modelShortName: (model: string) => string,
): SessionSummary | null {
  const inRange = fullTurns.filter(turn => turnInRange(turn.assistantCalls[0]?.timestamp, range))
  if (inRange.length === 0) return null

  const modelBreakdown: SessionSummary['modelBreakdown'] = {}
  const toolBreakdown: SessionSummary['toolBreakdown'] = {}
  const mcpBreakdown: SessionSummary['mcpBreakdown'] = {}
  const bashBreakdown: SessionSummary['bashBreakdown'] = {}
  const categoryBreakdown: SessionSummary['categoryBreakdown'] = {} as SessionSummary['categoryBreakdown']
  const skillBreakdown: SessionSummary['skillBreakdown'] = {}
  const subagentBreakdown: SessionSummary['subagentBreakdown'] = {}
  const provenance = new Map<string, Set<string>>()

  let totalCost = 0
  let totalSavings = 0
  let totalEstimated = 0
  let totalInput = 0
  let totalOutput = 0
  let totalReasoning = 0
  let totalCacheRead = 0
  let totalCacheWrite = 0
  let apiCalls = 0
  let firstTs = ''
  let lastTs = ''

  for (const turn of inRange) {
    const turnCost = turn.assistantCalls.reduce((s, c) => s + c.costUSD, 0)
    const turnSavings = turn.assistantCalls.reduce((s, c) => s + (c.savingsUSD ?? 0), 0)

    const cat = categoryBreakdown[turn.category] ?? {
      turns: 0,
      costUSD: 0,
      savingsUSD: 0,
      retries: 0,
      editTurns: 0,
      oneShotTurns: 0,
    }
    categoryBreakdown[turn.category] = cat
    cat.turns++
    cat.costUSD += turnCost
    cat.savingsUSD += turnSavings
    if (turn.hasEdits) {
      cat.editTurns++
      cat.retries += turn.retries
      if (turn.retries === 0) cat.oneShotTurns++
    }

    if (turn.subCategory) {
      const skillKey = turn.subCategory
      if (!skillBreakdown[skillKey]) {
        skillBreakdown[skillKey] = { turns: 0, costUSD: 0, savingsUSD: 0, editTurns: 0, oneShotTurns: 0 }
      }
      const skill = skillBreakdown[skillKey]
      skill.turns++
      skill.costUSD += turnCost
      skill.savingsUSD += turnSavings
      if (turn.hasEdits) {
        skill.editTurns++
        if (turn.retries === 0) skill.oneShotTurns++
      }
    }

    for (const call of turn.assistantCalls) {
      const callSavings = call.savingsUSD ?? 0
      const callEstimated = call.isEstimated ? call.costUSD : 0
      totalCost += call.costUSD
      totalSavings += callSavings
      totalEstimated += callEstimated
      totalInput += call.usage.inputTokens
      totalOutput += call.usage.outputTokens
      totalReasoning += call.usage.reasoningTokens
      totalCacheRead += call.usage.cacheReadInputTokens
      totalCacheWrite += call.usage.cacheCreationInputTokens
      apiCalls++

      const modelKey = call.provider === 'devin' ? call.model : modelShortName(call.model)
      if (!modelBreakdown[modelKey]) {
        modelBreakdown[modelKey] = {
          calls: 0,
          costUSD: 0,
          savingsUSD: 0,
          estimatedCostUSD: 0,
          tokens: emptyTokens(),
        }
      }
      const model = modelBreakdown[modelKey]
      model.calls++
      model.costUSD += call.costUSD
      model.savingsUSD += callSavings
      model.estimatedCostUSD = (model.estimatedCostUSD ?? 0) + callEstimated
      model.tokens.inputTokens += call.usage.inputTokens
      model.tokens.outputTokens += call.usage.outputTokens
      model.tokens.cacheReadInputTokens += call.usage.cacheReadInputTokens
      model.tokens.cacheCreationInputTokens += call.usage.cacheCreationInputTokens
      model.tokens.reasoningTokens += call.usage.reasoningTokens
      if (call.rawModel && call.rawModel !== call.model) {
        let set = provenance.get(modelKey)
        if (!set) {
          set = new Set<string>()
          provenance.set(modelKey, set)
        }
        set.add(call.rawModel)
      }

      for (const tool of call.tools.filter(t => !t.startsWith('mcp__'))) {
        toolBreakdown[tool] = toolBreakdown[tool] ?? { calls: 0 }
        toolBreakdown[tool]!.calls++
      }
      for (const mcp of call.mcpTools) {
        const server = mcp.split('__')[1] ?? mcp
        mcpBreakdown[server] = mcpBreakdown[server] ?? { calls: 0 }
        mcpBreakdown[server]!.calls++
      }
      for (const cmd of call.bashCommands) {
        bashBreakdown[cmd] = bashBreakdown[cmd] ?? { calls: 0 }
        bashBreakdown[cmd]!.calls++
      }
      for (const sat of call.subagentTypes) {
        subagentBreakdown[sat] = subagentBreakdown[sat] ?? { calls: 0, costUSD: 0, savingsUSD: 0 }
        subagentBreakdown[sat]!.calls++
        subagentBreakdown[sat]!.costUSD += call.costUSD
        subagentBreakdown[sat]!.savingsUSD += callSavings
      }

      if (!firstTs || call.timestamp < firstTs) firstTs = call.timestamp
      if (!lastTs || call.timestamp > lastTs) lastTs = call.timestamp
    }
  }

  for (const [key, raws] of provenance) {
    const bucket = modelBreakdown[key]
    if (bucket && raws.size > 0) bucket.sourceModels = [...raws].sort()
  }

  const summary: SessionSummary = {
    sourceId: session.sourceId,
    isSidechain: session.isSidechain === 1,
    sessionId: session.sessionId,
    project: session.project ?? '',
    firstTimestamp: firstTs || inRange[0]?.timestamp || '',
    lastTimestamp: lastTs || inRange[inRange.length - 1]?.timestamp || '',
    totalCostUSD: totalCost,
    totalSavingsUSD: totalSavings,
    totalEstimatedCostUSD: totalEstimated,
    totalInputTokens: totalInput,
    totalOutputTokens: totalOutput,
    totalReasoningTokens: totalReasoning,
    totalCacheReadTokens: totalCacheRead,
    totalCacheWriteTokens: totalCacheWrite,
    apiCalls,
    turns: inRange,
    modelBreakdown,
    toolBreakdown,
    mcpBreakdown,
    bashBreakdown,
    categoryBreakdown,
    skillBreakdown,
    subagentBreakdown,
  }

  if (session.title) summary.title = session.title
  if (session.workingDirectory) summary.workingDirectory = session.workingDirectory
  if (session.agentType) summary.agentType = session.agentType
  if (session.parentSessionId) summary.parentSessionId = session.parentSessionId
  if (session.prLinks.length > 0) summary.prLinks = session.prLinks
  // A session with no stored links but turns that reference PRs still counts as PR-linked.
  if (inRange.some(turn => turn.prRefs?.length)) {
    const observed = new Set(summary.prLinks ?? [])
    for (const turn of inRange) for (const ref of turn.prRefs ?? []) observed.add(ref)
    if (observed.size > 0) summary.prLinks = [...observed].sort()
  }
  if (Object.keys(session.agentSpawnLinks).length > 0) summary.agentSpawnLinks = session.agentSpawnLinks
  if (session.ambiguousSpawnAgentIds.length > 0) summary.ambiguousSpawnAgentIds = session.ambiguousSpawnAgentIds
  if (session.everHadBranch === 1) summary.everHadBranch = true
  if (session.mcpInventory.length > 0) summary.mcpInventory = session.mcpInventory

  const spawnPrSets = buildSpawnPrSets(fullTurns)
  if (Object.keys(spawnPrSets).length > 0) summary.spawnPrSets = spawnPrSets

  const rangeStart = recomputeRangeStartPrRefs(fullTurns, range.start.getTime())
  if (rangeStart?.length) summary.prRefsAtRangeStart = rangeStart

  return summary
}

export function sessionProjectKey(summary: SessionSummary): string {
  return summary.projectKey ?? summary.project
}

/**
 * `project_path` may hold a bare label when no directory was known; only a native absolute path is
 * a real checkout. Lossy slugs are never parsed back into paths: those sessions go to the
 * per-provider orphan bucket.
 */
function attachCanonicalIdentity(summary: SessionSummary, session: LedgerSessionRow, provider: string): void {
  Object.assign(summary, canonicalSessionProject(session, provider))
}

export function buildSessionSummariesFromSnapshot(
  snapshot: LedgerQuerySnapshot,
  scope: AggregateScope,
): SessionSummary[] {
  return buildSessionSummariesFromSnapshotResult(snapshot, scope).summaries
}

export function buildSessionSummariesFromSnapshotResult(
  snapshot: LedgerQuerySnapshot,
  scope: AggregateScope,
): { summaries: SessionSummary[]; unpricedModels: readonly string[] } {
  const { scope: data, unpricedModels } = queryScopeFromSnapshotResult(snapshot, scope)

  const sessionKey = (sourceId: number, sessionId: string): string => `${sourceId}\0${sessionId}`

  const callsByKey = new Map<string, ScopedCall[]>()
  for (const call of data.calls) {
    const key = `${sessionKey(call.sourceId, call.sessionId)}\0${call.turnIndex}`
    const list = callsByKey.get(key)
    if (list) list.push(call)
    else callsByKey.set(key, [call])
  }

  const turnsBySession = new Map<string, ClassifiedTurn[]>()
  for (const turn of data.turns) {
    const key = `${sessionKey(turn.sourceId, turn.sessionId)}\0${turn.turnIndex}`
    const calls = (callsByKey.get(key) ?? []).sort((a, b) => a.callIndex - b.callIndex)
    const list = turnsBySession.get(sessionKey(turn.sourceId, turn.sessionId)) ?? []
    list.push(reconstructTurn(turn, calls.map(reconstructCall)))
    turnsBySession.set(sessionKey(turn.sourceId, turn.sessionId), list)
  }

  const sessionsByKey = new Map<string, LedgerSessionRow>()
  for (const session of data.sessions) sessionsByKey.set(sessionKey(session.sourceId, session.sessionId), session)

  const repoUrlBySource = new Map<number, string>()
  const providerBySource = new Map<number, string>()
  for (const source of snapshot.sources) {
    providerBySource.set(source.id, source.provider)
    if (source.repoUrl) repoUrlBySource.set(source.id, source.repoUrl)
  }

  const out: SessionSummary[] = []
  for (const [key, turns] of turnsBySession) {
    const session = sessionsByKey.get(key)
    if (!session) continue
    const turnsSorted = turns.sort((a, b) => {
      const ta = new Date(a.assistantCalls[0]?.timestamp ?? a.timestamp).getTime()
      const tb = new Date(b.assistantCalls[0]?.timestamp ?? b.timestamp).getTime()
      return ta - tb || a.timestamp.localeCompare(b.timestamp)
    })
    const assembled = assembleSession(session, turnsSorted, scope.range, model =>
      getShortModelName(model, name => resolveModelNameAlias(snapshot.catalogue, name)),
    )
    if (!assembled) continue
    attachCanonicalIdentity(assembled, session, providerBySource.get(session.sourceId) ?? 'unknown')
    const repoUrl = repoUrlBySource.get(session.sourceId)
    if (repoUrl) assembled.repoUrl = repoUrl
    out.push(assembled)
  }
  return { summaries: out.sort((a, b) => a.sessionId.localeCompare(b.sessionId)), unpricedModels }
}

export function buildSessionRowsFromSnapshot(snapshot: LedgerQuerySnapshot, scope: AggregateScope): SessionRow[] {
  return buildSessionSummariesFromSnapshot(snapshot, scope).map(summary =>
    sessionRowFromSummary(summary, summary.project),
  )
}

export function groupSummariesIntoProjects(sessions: SessionSummary[]): ProjectSummary[] {
  const byKey = new Map<string, SessionSummary[]>()
  for (const session of sessions) {
    const key = sessionProjectKey(session)
    const list = byKey.get(key)
    if (list) list.push(session)
    else byKey.set(key, [session])
  }
  return [...byKey.entries()].map(([key, list]) => {
    const first = list[0]!
    const canonicalPath = list.find(s => s.projectPath)?.projectPath
    return {
      project: orphanProviderOf(key) === null ? first.project : key,
      projectPath: canonicalPath ?? list.find(s => s.workingDirectory)?.workingDirectory ?? first.project,
      totalCostUSD: list.reduce((sum, s) => sum + s.totalCostUSD, 0),
      totalSavingsUSD: list.reduce((sum, s) => sum + s.totalSavingsUSD, 0),
      totalEstimatedCostUSD: list.reduce((sum, s) => sum + (s.totalEstimatedCostUSD ?? 0), 0),
      totalApiCalls: list.reduce((sum, s) => sum + s.apiCalls, 0),
      totalProxiedCostUSD: 0,
      sessions: list,
      repoUrl: list.find(s => s.repoUrl)?.repoUrl,
    }
  })
}
