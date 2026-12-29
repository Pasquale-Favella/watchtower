import {
  type CategoryComparison,
  type CompareFormatFn,
  type CompareModelStat,
  type ComparePair,
  type ComparePayload,
  type CompareProject,
  type CompareReport,
  type CompareRequest,
  type CompareWinner,
  type ComparisonRow,
  type WorkingStyleRow,
} from '@watchtower/shared/schemas/compare'

import type { SessionSummary } from '../../domain/observations/types.js'
import { getShortModelName } from '../../domain/pricing/model-names.js'
import type { PricingCatalogue } from '../../domain/pricing/pricing-calculation.js'
import { resolveModelNameAlias } from '../../domain/pricing/pricing-calculation.js'
import { normalizeProjectPathKey, orphanProviderOf } from '../../ingestion/normalization/parser-calculations.js'
import { sessionProjectKey } from './aggregate-calculation.js'

export type {
  CategoryComparison,
  CompareFormatFn,
  CompareModelStat,
  ComparePair,
  ComparePayload,
  CompareProject,
  CompareReport,
  CompareWinner,
  ComparisonRow,
  WorkingStyleRow,
} from '@watchtower/shared/schemas/compare'

/**
 * Rows are keyed by raw model so quality and style stay comparable after an Alias; costs use the
 * repriced display cost so money matches the other views. Self-correction uses editTurns/totalTurns
 * because the ledger keeps no assistant text (ADR 0008).
 */
type ModelAcc = Omit<CompareModelStat, 'model' | 'displayName'>

function emptyAcc(): ModelAcc {
  return {
    calls: 0,
    costUSD: 0,
    outputTokens: 0,
    inputTokens: 0,
    cacheReadTokens: 0,
    totalTurns: 0,
    editTurns: 0,
    oneShotTurns: 0,
    retries: 0,
  }
}

function rawIdentity(call: { model: string; rawModel?: string }): string {
  return call.rawModel ?? call.model
}

function accumulateModelStats(sessions: SessionSummary[], catalogue: PricingCatalogue): CompareModelStat[] {
  const byModel = new Map<string, ModelAcc>()

  const ensure = (model: string): ModelAcc => {
    let acc = byModel.get(model)
    if (!acc) {
      acc = emptyAcc()
      byModel.set(model, acc)
    }
    return acc
  }

  for (const session of sessions) {
    for (const turn of session.turns) {
      if (turn.assistantCalls.length === 0) continue
      // The first call owns the turn-level figures; other models in the turn (subagents) count only
      // their calls.
      const primary = turn.assistantCalls[0]
      if (!primary) continue
      const primaryRaw = rawIdentity(primary)
      if (primaryRaw === '<synthetic>') continue
      const primaryAcc = ensure(primaryRaw)
      primaryAcc.totalTurns++
      if (turn.hasEdits) {
        primaryAcc.editTurns++
        if (turn.retries === 0) primaryAcc.oneShotTurns++
      }
      primaryAcc.retries += turn.retries

      for (const call of turn.assistantCalls) {
        const raw = rawIdentity(call)
        if (raw === '<synthetic>') continue
        const acc = raw === primaryRaw ? primaryAcc : ensure(raw)
        acc.calls++
        acc.costUSD += call.costUSD
        acc.outputTokens += call.usage.outputTokens
        acc.inputTokens += call.usage.inputTokens
        acc.cacheReadTokens += call.usage.cacheReadInputTokens
      }
    }
  }

  return [...byModel.entries()].map(([model, acc]) => ({
    model,
    displayName: getShortModelName(model, name => resolveModelNameAlias(catalogue, name)),
    ...acc,
  }))
}

function pickWinner(valueA: number | null, valueB: number | null, higherIsBetter: boolean | null): CompareWinner {
  if (higherIsBetter === null || valueA === null || valueB === null) return 'none'
  if (valueA === valueB) return 'tie'
  if (higherIsBetter) return valueA > valueB ? 'a' : 'b'
  return valueA < valueB ? 'a' : 'b'
}

type MetricDef = {
  label: string
  formatFn: CompareFormatFn
  higherIsBetter: boolean | null
  compute: (s: CompareModelStat) => number | null
}

const METRICS: MetricDef[] = [
  { label: 'Calls', formatFn: 'number', higherIsBetter: null, compute: s => s.calls },
  { label: 'Total cost', formatFn: 'cost', higherIsBetter: null, compute: s => s.costUSD },
  { label: 'Input tokens', formatFn: 'compact', higherIsBetter: null, compute: s => s.inputTokens },
  { label: 'Output tokens', formatFn: 'compact', higherIsBetter: null, compute: s => s.outputTokens },
  {
    label: 'One-shot rate',
    formatFn: 'percent',
    higherIsBetter: true,
    compute: s => (s.editTurns > 0 ? (s.oneShotTurns / s.editTurns) * 100 : null),
  },
  {
    // Retries of all the model's primary turns over edit turns, so the rate can exceed 1.
    label: 'Retry rate',
    formatFn: 'decimal',
    higherIsBetter: false,
    compute: s => (s.editTurns > 0 ? s.retries / s.editTurns : null),
  },
  {
    label: 'Self-correction rate',
    formatFn: 'percent',
    higherIsBetter: false,
    compute: s => (s.totalTurns > 0 ? (s.editTurns / s.totalTurns) * 100 : null),
  },
  {
    label: 'Cache hit rate',
    formatFn: 'percent',
    higherIsBetter: true,
    compute: s => {
      // Excludes cache writes, like the cache hit rate elsewhere in the app.
      const total = s.inputTokens + s.cacheReadTokens
      return total > 0 ? (s.cacheReadTokens / total) * 100 : null
    },
  },
]

function computeComparison(a: CompareModelStat, b: CompareModelStat): ComparisonRow[] {
  return METRICS.map(metric => {
    const valueA = metric.compute(a)
    const valueB = metric.compute(b)
    return {
      label: metric.label,
      valueA,
      valueB,
      formatFn: metric.formatFn,
      winner: pickWinner(valueA, valueB, metric.higherIsBetter),
    }
  })
}

type CategoryAcc = { turns: number; editTurns: number; oneShotTurns: number }

function computeCategoryComparison(sessions: SessionSummary[], modelA: string, modelB: string): CategoryComparison[] {
  const mapA = new Map<string, CategoryAcc>()
  const mapB = new Map<string, CategoryAcc>()

  const ensure = (map: Map<string, CategoryAcc>, category: string): CategoryAcc => {
    let acc = map.get(category)
    if (!acc) {
      acc = { turns: 0, editTurns: 0, oneShotTurns: 0 }
      map.set(category, acc)
    }
    return acc
  }

  for (const session of sessions) {
    for (const turn of session.turns) {
      if (turn.assistantCalls.length === 0) continue
      const primaryCall = turn.assistantCalls[0]
      if (!primaryCall) continue
      const primary = rawIdentity(primaryCall)
      if (primary === '<synthetic>') continue
      if (primary !== modelA && primary !== modelB) continue

      const acc = ensure(primary === modelA ? mapA : mapB, turn.category)
      acc.turns++
      if (turn.hasEdits) {
        acc.editTurns++
        if (turn.retries === 0) acc.oneShotTurns++
      }
    }
  }

  const allCategories = new Set([...mapA.keys(), ...mapB.keys()])
  const result: CategoryComparison[] = []
  for (const category of allCategories) {
    const a = mapA.get(category)
    const b = mapB.get(category)
    if ((!a || a.editTurns === 0) && (!b || b.editTurns === 0)) continue

    result.push({
      category,
      turnsA: a?.turns ?? 0,
      editTurnsA: a?.editTurns ?? 0,
      oneShotRateA: a && a.editTurns > 0 ? (a.oneShotTurns / a.editTurns) * 100 : null,
      turnsB: b?.turns ?? 0,
      editTurnsB: b?.editTurns ?? 0,
      oneShotRateB: b && b.editTurns > 0 ? (b.oneShotTurns / b.editTurns) * 100 : null,
      winner: pickWinner(
        a && a.editTurns > 0 ? (a.oneShotTurns / a.editTurns) * 100 : null,
        b && b.editTurns > 0 ? (b.oneShotTurns / b.editTurns) * 100 : null,
        true,
      ),
    })
  }

  return result.sort((x, y) => y.turnsA + y.turnsB - (x.turnsA + x.turnsB))
}

const PLANNING_TOOLS = new Set(['TaskCreate', 'TaskUpdate', 'TodoWrite', 'EnterPlanMode', 'ExitPlanMode'])

function computeWorkingStyle(sessions: SessionSummary[], modelA: string, modelB: string): WorkingStyleRow[] {
  type StyleAcc = {
    totalTurns: number
    agentSpawns: number
    planModeUses: number
    totalToolCalls: number
    fastModeCalls: number
  }
  const sA: StyleAcc = { totalTurns: 0, agentSpawns: 0, planModeUses: 0, totalToolCalls: 0, fastModeCalls: 0 }
  const sB: StyleAcc = { totalTurns: 0, agentSpawns: 0, planModeUses: 0, totalToolCalls: 0, fastModeCalls: 0 }

  for (const session of sessions) {
    for (const turn of session.turns) {
      if (turn.assistantCalls.length === 0) continue
      const primaryCall = turn.assistantCalls[0]
      if (!primaryCall) continue
      const primary = rawIdentity(primaryCall)
      if (primary === '<synthetic>') continue
      if (primary !== modelA && primary !== modelB) continue

      const s = primary === modelA ? sA : sB
      s.totalTurns++
      const turnTools = turn.assistantCalls.flatMap(call => call.tools)
      if (turnTools.some(tool => PLANNING_TOOLS.has(tool)) || turn.assistantCalls.some(call => call.hasPlanMode)) {
        s.planModeUses++
      }
      for (const call of turn.assistantCalls) {
        s.totalToolCalls += call.tools.length
        if (call.hasAgentSpawn) s.agentSpawns++
        if (call.speed === 'fast') s.fastModeCalls++
      }
    }
  }

  const pct = (num: number, den: number): number | null => (den > 0 ? (num / den) * 100 : null)
  const avg = (num: number, den: number): number | null => (den > 0 ? num / den : null)

  return [
    {
      label: 'Delegation rate',
      valueA: pct(sA.agentSpawns, sA.totalTurns),
      valueB: pct(sB.agentSpawns, sB.totalTurns),
      formatFn: 'percent',
    },
    {
      label: 'Planning rate',
      valueA: pct(sA.planModeUses, sA.totalTurns),
      valueB: pct(sB.planModeUses, sB.totalTurns),
      formatFn: 'percent',
    },
    {
      label: 'Avg tools / turn',
      valueA: avg(sA.totalToolCalls, sA.totalTurns),
      valueB: avg(sB.totalToolCalls, sB.totalTurns),
      formatFn: 'decimal',
    },
    {
      label: 'Fast mode usage',
      valueA: pct(sA.fastModeCalls, sA.totalTurns),
      valueB: pct(sB.fastModeCalls, sB.totalTurns),
      formatFn: 'percent',
    },
  ]
}

/** Keeps the half of the pair that the models cover and fills the other with the costliest remaining model. */
function resolvePair(
  models: CompareModelStat[],
  pair: ComparePair | undefined,
): { a: CompareModelStat; b: CompareModelStat } | null {
  const pickedA = models.find(model => model.model === pair?.modelA)
  const pickedB = models.find(model => model.model === pair?.modelB && model !== pickedA)
  const a = pickedA ?? models.find(model => model !== pickedB)
  const b = pickedB ?? models.find(model => model !== a)
  return a && b ? { a, b } : null
}

/** The path a key was built from, in its original case; a case-folded key stands in for a path that differs. */
function projectPathOf(session: SessionSummary, key: string): string | null {
  const path = session.projectPath
  if (!path) return null
  return normalizeProjectPathKey(path) === key ? path : key
}

function listProjects(sessions: SessionSummary[]): CompareProject[] {
  const byKey = new Map<string, CompareProject>()
  for (const session of sessions) {
    const key = sessionProjectKey(session)
    if (byKey.has(key)) continue
    byKey.set(key, {
      key,
      name: session.project,
      path: projectPathOf(session, key),
      orphanProvider: orphanProviderOf(key),
    })
  }
  return [...byKey.values()].sort((a, b) => a.name.localeCompare(b.name) || a.key.localeCompare(b.key))
}

export function calculateComparePayload(
  scopedSessions: SessionSummary[],
  catalogue: PricingCatalogue,
  { pair, projectKey }: Pick<CompareRequest, 'pair' | 'projectKey'> = {},
): ComparePayload {
  const projects = listProjects(scopedSessions)
  const sessions =
    projectKey === undefined
      ? scopedSessions
      : scopedSessions.filter(session => sessionProjectKey(session) === projectKey)
  const models = accumulateModelStats(sessions, catalogue).sort(
    (a, b) => b.costUSD - a.costUSD || a.model.localeCompare(b.model),
  )

  const resolvedPair = resolvePair(models, pair)
  if (!resolvedPair) return { models, report: null, projects }
  const { a, b } = resolvedPair
  const reportBody: CompareReport = {
    modelA: a,
    modelB: b,
    metrics: computeComparison(a, b),
    categories: computeCategoryComparison(sessions, a.model, b.model),
    workingStyle: computeWorkingStyle(sessions, a.model, b.model),
  }
  return { models, report: reportBody, projects }
}
