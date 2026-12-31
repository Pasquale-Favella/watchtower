import { CATEGORY_LABELS, type SessionSummary, type TaskCategory } from '../../domain/observations/types.js'
import { getShortModelName } from '../../domain/pricing/model-names.js'
import { type PricingCatalogue, resolveModelNameAlias } from '../../domain/pricing/pricing-calculation.js'
import { inferProvider } from '../../domain/sessions/session-row.js'

export type PrRow = {
  url: string
  label: string
  cost: number
  savingsUSD: number
  sessions: number
  calls: number
  firstStarted: string
  lastEnded: string
  // True when a contributing session had only session-level prLinks, so this share is an even
  // split.
  approx: boolean
  models: string[]
  // Raw model ids per merged model; present only when an Alias merge happened.
  modelProvenance?: Record<string, string[]>
  // Omitted for approx rows: without turn data there is no honest per-category split.
  categories?: Array<{ name: string; cost: number }>
}

const GITHUB_PR_RE = /^https:\/\/github\.com\/([^/]+)\/([^/]+)\/pull\/(\d+)/
// GitLab keeps a `/-` segment before merge_requests, and may nest groups.
const GENERIC_PR_RE =
  /^https?:\/\/[^/]+\/(.+?)\/(?:-\/)?(?:pull|pulls|merge_requests|merge-requests|pull-requests)\/(\d+)(?:[/?#].*)?$/
const AZURE_PR_RE = /\/([^/]+)\/_git\/([^/]+)\/pullrequest\/(\d+)(?:[/?#].*)?$/i

function decodeSegment(segment: string): string {
  try {
    return decodeURIComponent(segment)
  } catch {
    return segment
  }
}

export function shortenPrUrl(url: string): string {
  const m = GITHUB_PR_RE.exec(url)
  if (m) return `${m[1]}/${m[2]}#${m[3]}`
  const azure = AZURE_PR_RE.exec(url)
  if (azure) return `${decodeSegment(azure[1]!)}/${decodeSegment(azure[2]!)}#${azure[3]}`
  const g = GENERIC_PR_RE.exec(url)
  if (g) {
    const segments = g[1]!.split('/').filter(s => s.length > 0)
    const repo = segments.slice(-2).join('/')
    if (repo) return `${repo}#${g[2]}`
  }
  return url
}

// `provenance` maps a model key to the raw ids an Alias folded into it; empty when no merge
// happened.
export type PrContribution = {
  cost: number
  calls: number
  savingsUSD: number
  approx: boolean
  models: Map<string, number>
  categories: Map<string, number>
  provenance: Map<string, Set<string>>
}

// `unattributed` is spend from turns before the session's first PR reference.
export type SessionPrAttribution = {
  perUrl: Map<string, PrContribution>
  unattributed: { cost: number; calls: number; savingsUSD: number }
}

type AttributableSession = {
  turns: Array<{
    prRefs?: string[]
    category?: string
    assistantCalls: Array<{ costUSD: number; savingsUSD?: number; model?: string; rawModel?: string }>
  }>
  prLinks?: string[]
  totalCostUSD: number
  apiCalls: number
  totalSavingsUSD: number
  // Refs of the last PR-referencing turn before the range start: that PR still owns later ref-less
  // turns.
  prRefsAtRangeStart?: string[]
}

function addToMap(m: Map<string, number>, key: string, value: number): void {
  m.set(key, (m.get(key) ?? 0) + value)
}

function setFor(m: Map<string, Set<string>>, key: string): Set<string> {
  let set = m.get(key)
  if (!set) {
    set = new Set<string>()
    m.set(key, set)
  }
  return set
}

function addProvenance(m: Map<string, Set<string>>, resolved: string, raw: string | undefined): void {
  if (!raw || raw === resolved) return
  setFor(m, resolved).add(raw)
}

function mergeProvenance(into: Map<string, Set<string>>, from: Map<string, Set<string>>): void {
  for (const [resolved, raws] of from) {
    const set = setFor(into, resolved)
    for (const raw of raws) set.add(raw)
  }
}

function recordModel(
  models: Map<string, number>,
  provenance: Map<string, Set<string>>,
  model: string,
  cost: number,
  raw: string | undefined,
): void {
  addToMap(models, model, cost)
  addProvenance(provenance, model, raw)
}

function ensureContribution(map: Map<string, PrContribution>, url: string): PrContribution {
  let e = map.get(url)
  if (!e) {
    e = {
      cost: 0,
      calls: 0,
      savingsUSD: 0,
      approx: false,
      models: new Map(),
      categories: new Map(),
      provenance: new Map(),
    }
    map.set(url, e)
  }
  return e
}

// Largest-remainder split, so integer call counts still sum to `total`.
export function allocateEven(total: number, n: number): number[] {
  const base = Math.floor(total / n)
  const extra = total - base * n
  return Array.from({ length: n }, (_, i) => base + (i < extra ? 1 : 0))
}

// A subagent subtree to fold into its launching turn's PR. `spawnAtMs` is the top child's first
// activity; `firstTs`/`lastTs` span the whole subtree. The maps must sum to `cost`.
export type ChildFold = {
  agentId: string
  cost: number
  calls: number
  savingsUSD: number
  spawnAtMs: number
  firstTs: string
  lastTs: string
  models: Map<string, number>
  categories: Map<string, number>
  provenance: Map<string, Set<string>>
  foldedSessions: number
}

function parseMs(ts: string | undefined): number {
  return ts ? Date.parse(ts) : NaN
}

// A child with its own PR links attributes standalone and must never fold into a parent, or its
// spend is counted twice.
function selfLinks(session: { prLinks?: string[] }): boolean {
  return !!session.prLinks?.length
}

// Session ids are not unique across providers, so parents are keyed by provider + id. Subagent
// linkage is Claude-only, and a fold anchor has no in-range turns to infer a provider from. NUL
// separates keys because it cannot appear in a provider, project or session id.
const KEY_SEP = String.fromCharCode(0)

function linkageProvider(session: SessionSummary): string {
  if (session.parentSessionId || session.agentSpawnLinks || session.spawnPrSets) return 'claude'
  return inferProvider(session)
}
function providerSessionKey(session: SessionSummary): string {
  return `${linkageProvider(session)}${KEY_SEP}${session.sessionId}`
}
function providerParentKey(session: SessionSummary): string {
  return `${linkageProvider(session)}${KEY_SEP}${session.parentSessionId ?? ''}`
}

function rowSessionKey(session: SessionSummary): string {
  return `${linkageProvider(session)}${KEY_SEP}${session.project}${KEY_SEP}${session.sessionId}`
}

// Sorts object keys but keeps array order: callers pre-sort arrays that are sets.
function canonicalize(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(canonicalize)
  if (value && typeof value === 'object') {
    const out: Record<string, unknown> = {}
    for (const k of Object.keys(value as Record<string, unknown>).sort()) {
      out[k] = canonicalize((value as Record<string, unknown>)[k])
    }
    return out
  }
  return value
}

const sortedCopy = (a: readonly string[] | undefined): string[] => [...(a ?? [])].sort()

function sortedRecord(rec: Record<string, string[]> | undefined): Record<string, string[]> {
  const out: Record<string, string[]> = {}
  for (const k of Object.keys(rec ?? {})) out[k] = sortedCopy(rec![k])
  return out
}

// Tells identical copies of a session (fold once) from different records sharing an id (fold
// neither). Set-like fields are sorted; turn order is significant.
function sessionFingerprint(s: SessionSummary): string {
  return JSON.stringify(
    canonicalize({
      cost: s.totalCostUSD,
      calls: s.apiCalls,
      first: s.firstTimestamp,
      last: s.lastTimestamp,
      parent: s.parentSessionId ?? '',
      agent: s.agentId ?? '',
      prLinks: sortedCopy(s.prLinks),
      rangeStart: sortedCopy(s.prRefsAtRangeStart),
      ambiguous: sortedCopy(s.ambiguousSpawnAgentIds),
      spawnLinks: s.agentSpawnLinks ?? {},
      spawnPrSets: sortedRecord(s.spawnPrSets),
      turns: s.turns.map(t => {
        const modelCost: Record<string, number> = {}
        for (const c of t.assistantCalls) if (c.model) modelCost[c.model] = (modelCost[c.model] ?? 0) + c.costUSD
        return {
          ts: t.assistantCalls[0]?.timestamp ?? t.timestamp ?? '',
          prRefs: sortedCopy(t.prRefs),
          cost: t.assistantCalls.reduce((n, c) => n + c.costUSD, 0),
          calls: t.assistantCalls.length,
          savings: t.assistantCalls.reduce((n, c) => n + (c.savingsUSD ?? 0), 0),
          models: modelCost,
        }
      }),
    }),
  )
}

// Same only for the same provider + id and an identical record, so a different record sharing the
// raw id is not dropped.
export function sessionIdentity(session: SessionSummary): string {
  return `${providerSessionKey(session)}${KEY_SEP}${sessionFingerprint(session)}`
}

export function buildSubagentIndex(sessions: SessionSummary[]): Map<string, SessionSummary[]> {
  const index = new Map<string, SessionSummary[]>()
  for (const session of sessions) {
    if (!session.parentSessionId) continue
    const key = providerParentKey(session)
    const list = index.get(key)
    if (list) list.push(session)
    else index.set(key, [session])
  }
  return index
}

// `claimed` must be shared by all direct children of a parent: it folds a descendant reachable by
// two paths once and stops parent-link cycles. `spawnAtMs` stays the top child's.
function buildChildFold(
  child: SessionSummary,
  index: Map<string, SessionSummary[]>,
  claimed: Set<string>,
  ambiguous: Set<string>,
): ChildFold {
  claimed.add(child.sessionId)
  const models = new Map<string, number>()
  const categories = new Map<string, number>()
  const provenance = new Map<string, Set<string>>()
  for (const turn of child.turns) {
    let turnCost = 0
    for (const call of turn.assistantCalls) {
      turnCost += call.costUSD
      if (call.model) {
        recordModel(models, provenance, call.model, call.costUSD, call.rawModel)
      }
    }
    if (turn.category) addToMap(categories, turn.category, turnCost)
  }
  const fold: ChildFold = {
    agentId: child.agentId ?? child.sessionId,
    cost: child.totalCostUSD,
    calls: child.apiCalls,
    savingsUSD: child.totalSavingsUSD,
    spawnAtMs: parseMs(child.firstTimestamp),
    firstTs: child.firstTimestamp,
    lastTs: child.lastTimestamp,
    models,
    categories,
    provenance,
    foldedSessions: 1,
  }
  for (const gc of index.get(providerSessionKey(child)) ?? []) {
    if (claimed.has(gc.sessionId) || selfLinks(gc) || ambiguous.has(providerSessionKey(gc))) continue
    const gcf = buildChildFold(gc, index, claimed, ambiguous)
    fold.cost += gcf.cost
    fold.calls += gcf.calls
    fold.savingsUSD += gcf.savingsUSD
    fold.foldedSessions += gcf.foldedSessions
    for (const [m, c] of gcf.models) addToMap(fold.models, m, c)
    mergeProvenance(fold.provenance, gcf.provenance)
    for (const [cat, c] of gcf.categories) addToMap(fold.categories, cat, c)
    if (gcf.firstTs && (!fold.firstTs || gcf.firstTs < fold.firstTs)) fold.firstTs = gcf.firstTs
    if (gcf.lastTs > fold.lastTs) fold.lastTs = gcf.lastTs
  }
  return fold
}

// `prSet: null` means the parent's unattributed spend; `unlinked` means it contributes nothing.
export type ResolvedChild = { fold: ChildFold; prSet: string[] | null; unlinked: boolean }

function turnStartTs(turn: { timestamp?: string; assistantCalls: Array<{ timestamp?: string }> }): string {
  return turn.assistantCalls[0]?.timestamp || turn.timestamp || ''
}

// For a child the parent did spawn but whose launching turn is unknown: starting within this window
// after the parent's last turn, it folds into that turn instead of vanishing.
const AMBIGUOUS_SPAWN_GRACE_MS = 30 * 60 * 1000

// Uses the parent's unfiltered turns so a date range cannot misattribute. An empty `spawnPrSets`
// entry means the spawn had no active PR. Without a spawn id, first activity is matched to the
// parent's turns by epoch ms, since timestamps mix UTC offsets.
function resolveChild(parent: SessionSummary, fold: ChildFold): ResolvedChild {
  const spawnId = parent.agentSpawnLinks?.[fold.agentId]
  if (
    spawnId !== undefined &&
    parent.spawnPrSets &&
    Object.prototype.hasOwnProperty.call(parent.spawnPrSets, spawnId)
  ) {
    const prs = parent.spawnPrSets[spawnId]!
    return { fold, prSet: prs.length ? prs : null, unlinked: false }
  }
  const ms = fold.spawnAtMs
  if (Number.isNaN(ms)) return { fold, prSet: null, unlinked: true }
  const lastMs = parseMs(parent.lastTimestamp)
  if (!Number.isNaN(lastMs) && ms > lastMs) {
    const ambiguousPairing = !!parent.ambiguousSpawnAgentIds?.includes(fold.agentId)
    if (!(ambiguousPairing && ms - lastMs <= AMBIGUOUS_SPAWN_GRACE_MS)) {
      return { fold, prSet: null, unlinked: true }
    }
    // Falls through: the walk below ends on the last turn's PR set.
  }
  let current: string[] | null = parent.prRefsAtRangeStart?.length ? parent.prRefsAtRangeStart : null
  for (const turn of parent.turns) {
    const tMs = parseMs(turnStartTs(turn))
    if (Number.isNaN(tMs)) continue
    if (tMs <= ms) {
      if (turn.prRefs?.length) current = turn.prRefs
    } else break
  }
  return { fold, prSet: current, unlinked: false }
}

// When two distinct parents share a key the child folds into neither (correctness over coverage).
export type SubagentAttribution = Map<string, ResolvedChild[]>

export function resolveSubagentAttribution(
  sessions: SessionSummary[],
  anchors: SessionSummary[] = [],
): SubagentAttribution {
  const index = buildSubagentIndex(sessions)
  // A key is ambiguous when distinct records carry it, with or without prLinks: a child cannot tell
  // which one spawned it.
  const fpByKey = new Map<string, Set<string>>()
  const note = (s: SessionSummary): void => {
    const k = providerSessionKey(s)
    const set = fpByKey.get(k)
    if (set) set.add(sessionFingerprint(s))
    else fpByKey.set(k, new Set([sessionFingerprint(s)]))
  }
  for (const s of sessions) note(s)
  for (const a of anchors) note(a)
  const ambiguous = new Set<string>()
  for (const [k, fps] of fpByKey) if (fps.size > 1) ambiguous.add(k)

  const out: SubagentAttribution = new Map()
  const resolveParent = (parent: SessionSummary): void => {
    if (!parent.prLinks?.length) return
    const k = providerSessionKey(parent)
    if (out.has(k)) return
    if (ambiguous.has(k)) {
      out.set(k, [])
      return
    }
    const direct = index.get(k)
    if (!direct?.length) return
    const claimed = new Set<string>()
    const resolved: ResolvedChild[] = []
    for (const child of direct) {
      if (claimed.has(child.sessionId) || selfLinks(child) || ambiguous.has(providerSessionKey(child))) continue
      resolved.push(resolveChild(parent, buildChildFold(child, index, claimed, ambiguous)))
    }
    if (resolved.length) out.set(k, resolved)
  }
  for (const parent of sessions) resolveParent(parent)
  for (const anchor of anchors) resolveParent(anchor)
  return out
}

// Each turn belongs to the PRs most recently referenced, split evenly across them; turns before the
// first reference are unattributed. A session with only session-level `prLinks` (expired
// transcript) is split evenly and marked `approx`, without categories.
export function attributeSessionPrSpend(session: AttributableSession): SessionPrAttribution {
  const perUrl = new Map<string, PrContribution>()
  const unattributed = { cost: 0, calls: 0, savingsUSD: 0 }

  const hasTurnRefs = session.turns.some(t => t.prRefs?.length) || !!session.prRefsAtRangeStart?.length
  if (!hasTurnRefs) {
    const links = session.prLinks
    if (links?.length) {
      const legacyModels = new Map<string, number>()
      const legacyProvenance = new Map<string, Set<string>>()
      for (const turn of session.turns) {
        for (const call of turn.assistantCalls) {
          if (call.model) {
            recordModel(legacyModels, legacyProvenance, call.model, call.costUSD, call.rawModel)
          }
        }
      }
      const share = 1 / links.length
      const callAlloc = allocateEven(session.apiCalls, links.length)
      links.forEach((url, i) => {
        const e = ensureContribution(perUrl, url)
        e.cost += session.totalCostUSD * share
        e.calls += callAlloc[i]!
        e.savingsUSD += session.totalSavingsUSD * share
        e.approx = true
        for (const [m, mc] of legacyModels) addToMap(e.models, m, mc * share)
        mergeProvenance(e.provenance, legacyProvenance)
      })
    }
    return { perUrl, unattributed }
  }

  let current: string[] | null = session.prRefsAtRangeStart?.length ? session.prRefsAtRangeStart : null
  for (const turn of session.turns) {
    if (turn.prRefs?.length) current = turn.prRefs
    const cost = turn.assistantCalls.reduce((s, c) => s + c.costUSD, 0)
    const calls = turn.assistantCalls.length
    const savings = turn.assistantCalls.reduce((s, c) => s + (c.savingsUSD ?? 0), 0)
    if (cost === 0 && calls === 0 && savings === 0) continue
    if (current === null) {
      unattributed.cost += cost
      unattributed.calls += calls
      unattributed.savingsUSD += savings
      continue
    }
    const modelCostInTurn = new Map<string, number>()
    const modelProvenanceInTurn = new Map<string, Set<string>>()
    for (const call of turn.assistantCalls) {
      if (call.model) {
        recordModel(modelCostInTurn, modelProvenanceInTurn, call.model, call.costUSD, call.rawModel)
      }
    }
    const share = 1 / current.length
    const callAlloc = allocateEven(calls, current.length)
    current.forEach((url, i) => {
      const e = ensureContribution(perUrl, url)
      e.cost += cost * share
      e.calls += callAlloc[i]!
      e.savingsUSD += savings * share
      if (turn.category) addToMap(e.categories, turn.category, cost * share)
      for (const [m, mc] of modelCostInTurn) addToMap(e.models, m, mc * share)
      mergeProvenance(e.provenance, modelProvenanceInTurn)
    })
  }
  return { perUrl, unattributed }
}

// `cost` = attributed + unattributed, including folded subagent runs, so it can exceed the parents'
// own spend. `sessions` counts parent sessions only, without fold anchors.
export type PrTotals = {
  cost: number
  sessions: number
  subagentSessions: number
  attributedCost: number
  unattributedCost: number
}
export type PrAttribution = { rows: PrRow[]; totals: PrTotals }

// Rows and totals come from one pass so they cannot disagree.
export function buildPrAttribution(
  sessions: SessionSummary[],
  anchors: SessionSummary[],
  catalogue: PricingCatalogue,
): PrAttribution {
  const getDisplayModelName = (model: string): string =>
    getShortModelName(model, name => resolveModelNameAlias(catalogue, name))
  const byUrl = new Map<
    string,
    {
      cost: number
      savingsUSD: number
      calls: number
      approx: boolean
      legacyCost: number
      sessions: Set<string>
      firstStarted: string
      lastEnded: string
      models: Map<string, number>
      categories: Map<string, number>
      provenance: Map<string, Set<string>>
    }
  >()
  const attribution = resolveSubagentAttribution(sessions, anchors)
  let attributedCost = 0
  let unattributedCost = 0
  let parentSessions = 0
  let subagentSessions = 0

  // `sessionKey` is the parent's, so a folded child does not raise the row's session count.
  const addTo = (
    url: string,
    sessionKey: string,
    firstTs: string,
    lastTs: string,
    cost: number,
    savings: number,
    calls: number,
    approx: boolean,
    models: Map<string, number>,
    categories: Map<string, number>,
    provenance: Map<string, Set<string>>,
  ): void => {
    if (cost === 0 && calls === 0 && savings === 0) return
    const row = byUrl.get(url) ?? {
      cost: 0,
      savingsUSD: 0,
      calls: 0,
      approx: false,
      legacyCost: 0,
      sessions: new Set<string>(),
      firstStarted: firstTs,
      lastEnded: lastTs,
      models: new Map<string, number>(),
      categories: new Map<string, number>(),
      provenance: new Map<string, Set<string>>(),
    }
    row.cost += cost
    row.savingsUSD += savings
    row.calls += calls
    row.sessions.add(sessionKey)
    if (approx) {
      row.approx = true
      row.legacyCost += cost
    }
    for (const [m, mc] of models) addToMap(row.models, m, mc)
    for (const [cat, cc] of categories) addToMap(row.categories, cat, cc)
    mergeProvenance(row.provenance, provenance)
    if (firstTs && (!row.firstStarted || firstTs < row.firstStarted)) row.firstStarted = firstTs
    if (lastTs && lastTs > row.lastEnded) row.lastEnded = lastTs
    byUrl.set(url, row)
  }

  // Once per key: duplicate parent sessions share the same resolved children and would
  // double-count.
  const foldedKeys = new Set<string>()
  const foldChildren = (parent: SessionSummary): void => {
    const key = providerSessionKey(parent)
    if (foldedKeys.has(key)) return
    foldedKeys.add(key)
    const sessionKey = rowSessionKey(parent)
    for (const rc of attribution.get(key) ?? []) {
      if (rc.unlinked) continue
      subagentSessions += rc.fold.foldedSessions
      if (!rc.prSet?.length) {
        unattributedCost += rc.fold.cost
        continue
      }
      attributedCost += rc.fold.cost
      const prs = rc.prSet
      const share = 1 / prs.length
      const callAlloc = allocateEven(rc.fold.calls, prs.length)
      prs.forEach((url, i) => {
        const models = new Map<string, number>()
        for (const [m, mc] of rc.fold.models) models.set(m, mc * share)
        const categories = new Map<string, number>()
        for (const [cat, cc] of rc.fold.categories) categories.set(cat, cc * share)
        addTo(
          url,
          sessionKey,
          rc.fold.firstTs,
          rc.fold.lastTs,
          rc.fold.cost * share,
          rc.fold.savingsUSD * share,
          callAlloc[i]!,
          false,
          models,
          categories,
          rc.fold.provenance,
        )
      })
    }
  }

  for (const session of sessions) {
    if (!session.prLinks?.length) continue
    parentSessions += 1
    const sessionKey = rowSessionKey(session)
    const { perUrl, unattributed } = attributeSessionPrSpend(session)
    for (const [url, c] of perUrl) {
      attributedCost += c.cost
      addTo(
        url,
        sessionKey,
        session.firstTimestamp,
        session.lastTimestamp,
        c.cost,
        c.savingsUSD,
        c.calls,
        c.approx,
        c.models,
        c.categories,
        c.provenance,
      )
    }
    unattributedCost += unattributed.cost
    foldChildren(session)
  }
  // Anchors have no in-range turns: they fold children but do not count as sessions.
  for (const anchor of anchors) {
    if (!anchor.prLinks?.length) continue
    foldChildren(anchor)
  }

  const rows = [...byUrl.entries()]
    .map(([url, r]) => {
      // `<synthetic>` is an internal accounting bucket, not a model the user chose.
      const shortCosts = new Map<string, number>()
      const shortProvenance = new Map<string, Set<string>>()
      for (const [raw, mc] of r.models) {
        if (raw === '<synthetic>') continue
        addToMap(shortCosts, getDisplayModelName(raw), mc)
      }
      for (const [resolved, raws] of r.provenance) {
        if (resolved === '<synthetic>' || raws.size === 0) continue
        const short = getDisplayModelName(resolved)
        const set = setFor(shortProvenance, short)
        for (const raw of raws) set.add(raw)
      }
      const modelProvenance: Record<string, string[]> = {}
      for (const [short, raws] of shortProvenance) {
        modelProvenance[short] = [...raws].sort()
      }
      const models = [...shortCosts.entries()]
        .sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]))
        .map(([name]) => name)
      const categories = [...r.categories.entries()].map(([cat, cost]) => ({
        name: CATEGORY_LABELS[cat as TaskCategory] ?? cat,
        cost,
      }))
      // Makes the categories of a part-legacy row add up to its cost.
      if (categories.length > 0 && r.legacyCost > 0) {
        categories.push({ name: 'Legacy estimate (no per-turn detail)', cost: r.legacyCost })
      }
      categories.sort((a, b) => b.cost - a.cost || a.name.localeCompare(b.name))
      return {
        url,
        label: shortenPrUrl(url),
        cost: r.cost,
        savingsUSD: r.savingsUSD,
        sessions: r.sessions.size,
        calls: r.calls,
        firstStarted: r.firstStarted,
        lastEnded: r.lastEnded,
        approx: r.approx,
        models,
        ...(Object.keys(modelProvenance).length > 0 ? { modelProvenance } : {}),
        ...(categories.length ? { categories } : {}),
      }
    })
    .sort((a, b) => b.cost - a.cost)

  return {
    rows,
    totals: {
      cost: attributedCost + unattributedCost,
      sessions: parentSessions,
      subagentSessions,
      attributedCost,
      unattributedCost,
    },
  }
}
