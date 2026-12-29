import {
  buildSessionRowsFromSnapshot,
  buildSessionSummariesFromSnapshot,
  groupSummariesIntoProjects,
} from '@watchtower/core/analytics/projections/aggregate-calculation'
import { queryCompareView } from '@watchtower/core/application/queries/compare-query'
import type { LedgerQuerySnapshot } from '@watchtower/core/application/queries/ledger-query-snapshot'
import { loadLedgerQuerySnapshotEffect } from '@watchtower/core/application/queries/ledger-query-snapshot'
import { querySpendView } from '@watchtower/core/application/queries/spend-query'
import type { SessionSummary } from '@watchtower/core/domain/observations/types'
import { normalizeProjectPathKey } from '@watchtower/core/ingestion/normalization/parser-calculations'
import { LedgerConfig, LedgerIngest } from '@watchtower/core/ports/repository'
import type { ComparePayload } from '@watchtower/shared/schemas/compare'
import type { PortInput } from '@watchtower/shared/schemas/port'
import type { SpendPayload } from '@watchtower/shared/schemas/spend'
import * as Effect from 'effect/Effect'
import { describe, expect, it } from 'vitest'

import type { CachedCall } from '../src/ingestion/session-cache.js'
import type { EngineRuntime } from '../src/runtime/engine-runtime.js'
import { buildFixtureCachedCall, buildFixtureCachedFile, buildFixtureCachedTurn } from './fixtures/cached-file.js'
import { atTime, openLedgerFixture, viewInputs } from './fixtures/ledger-runtime.js'

// One checkout spelled four ways by four providers must form one project shell; orphans and nested checkouts stay
// separate.

const NATIVE = process.platform === 'win32' ? 'C:/Users/tester/watchtower' : '/home/tester/watchtower'

const FULL_RANGE = { start: new Date('2026-06-02T00:00:00.000Z'), end: new Date('2026-08-01T00:00:00.000Z') }

function portIn(runtime: EngineRuntime, input: PortInput): void {
  runtime.runSync(Effect.flatMap(LedgerIngest, ingest => ingest.portIn(input)))
}

function snapshot(runtime: EngineRuntime): LedgerQuerySnapshot {
  const { catalogue, proxyPaths } = viewInputs({ period: 'lifetime' })
  return runtime.runSync(loadLedgerQuerySnapshotEffect({ catalogue, proxyPaths }))
}

function loadSummaries(runtime: EngineRuntime): SessionSummary[] {
  return buildSessionSummariesFromSnapshot(snapshot(runtime), { range: FULL_RANGE })
}

function querySpend(runtime: EngineRuntime): SpendPayload {
  const now = new Date('2026-08-01T00:00:00.000Z')
  return runtime.runSync(atTime(querySpendView(viewInputs({ period: 'lifetime' })), now))
}

function queryCompare(runtime: EngineRuntime, projectKey?: string): ComparePayload {
  const now = new Date('2026-08-01T00:00:00.000Z')
  return runtime.runSync(atTime(queryCompareView({ ...viewInputs({ period: 'lifetime' }), projectKey }), now))
}

function portSession(
  runtime: EngineRuntime,
  opts: {
    provider: string
    sessionId: string
    filePath: string
    project: string
    costUSD: number
    workingDirectory?: string
    canonicalCwd?: string
    models?: readonly string[]
  },
): void {
  const turnWith = (index: number, prompt: string, call: Partial<CachedCall>) =>
    buildFixtureCachedTurn(index, prompt, {
      sessionId: opts.sessionId,
      calls: [{ ...buildFixtureCachedCall(index), costUSD: opts.costUSD, ...call }],
    })
  const turns = opts.models
    ? opts.models.map((model, index) => turnWith(index, `Prompt ${index}`, { model }))
    : [turnWith(0, 'Do the thing', {})]
  const file = buildFixtureCachedFile({
    turns,
    ...(opts.workingDirectory ? { workingDirectory: opts.workingDirectory } : {}),
    ...(opts.canonicalCwd ? { canonicalCwd: opts.canonicalCwd, canonicalProjectName: 'watchtower' } : {}),
  })
  if (!opts.canonicalCwd) {
    // The fixture defaults to Claude-style canonical attribution, which would falsely unify sessions without a known
    // directory.
    delete (file as { canonicalCwd?: string }).canonicalCwd
    delete (file as { canonicalProjectName?: string }).canonicalProjectName
  }
  portIn(runtime, {
    provider: opts.provider,
    envFingerprint: 'env-demo',
    filePath: opts.filePath,
    verdict: 'new',
    project: opts.project,
    ...(opts.workingDirectory ? { workingDirectory: opts.workingDirectory } : {}),
    cachedFile: file,
  })
}

function portCheckout(runtime: EngineRuntime): void {
  portSession(runtime, {
    provider: 'opencode',
    sessionId: 'sess-a',
    filePath: '/tmp/tr-ident/opencode/sess-a.jsonl',
    project: 'C:-Users-tester-watchtower',
    costUSD: 0.1,
    workingDirectory: NATIVE,
  })
  portSession(runtime, {
    provider: 'codex',
    sessionId: 'sess-b',
    filePath: '/tmp/tr-ident/codex/sess-b.jsonl',
    project: 'Users-tester-watchtower',
    costUSD: 0.2,
    workingDirectory: NATIVE,
  })
  portSession(runtime, {
    provider: 'copilot',
    sessionId: 'sess-c',
    filePath: '/tmp/tr-ident/copilot/sess-c.jsonl',
    project: 'watchtower',
    costUSD: 0.3,
    workingDirectory: `${NATIVE}/`,
  })
  portSession(runtime, {
    provider: 'claude',
    sessionId: 'sess-d',
    filePath: '/tmp/tr-ident/claude/sess-d.jsonl',
    project: 'C--Users-tester-watchtower',
    costUSD: 0.4,
    canonicalCwd: NATIVE,
  })
}

describe('canonical project identity at the aggregation seam', () => {
  it('groups four spellings of one checkout into one shell with summed cost', () => {
    const { runtime } = openLedgerFixture()
    portCheckout(runtime)

    const summaries = loadSummaries(runtime)
    expect(summaries).toHaveLength(4)
    for (const summary of summaries) {
      expect(summary.projectKey).toBe(summaries[0]!.projectKey)
    }

    const shells = groupSummariesIntoProjects(summaries)
    expect(shells).toHaveLength(1)
    expect(shells[0]!.project).toBe('watchtower')
    expect(shells[0]!.projectPath).toBe(NATIVE)
    expect(shells[0]!.totalCostUSD).toBeCloseTo(1.0, 9)
    expect(shells[0]!.sessions).toHaveLength(4)
  })

  it('keeps session rows per-row with the canonical display label in session order', () => {
    const { runtime } = openLedgerFixture()
    portCheckout(runtime)

    const rows = buildSessionRowsFromSnapshot(snapshot(runtime), { range: FULL_RANGE })
    expect(rows.map(r => r.sessionId)).toEqual(['sess-a', 'sess-b', 'sess-c', 'sess-d'])
    for (const row of rows) expect(row.project).toBe('watchtower')
    expect(rows.reduce((sum, r) => sum + r.cost, 0)).toBeCloseTo(1.0, 9)
  })

  it('buckets directory-less sessions per provider instead of scattering or merging', () => {
    const { runtime } = openLedgerFixture()
    portSession(runtime, {
      provider: 'opencode',
      sessionId: 'sess-uuid-1',
      filePath: '/tmp/tr-ident/legacy/sess-uuid-1.jsonl',
      project: 'sess-uuid-1',
      costUSD: 0.5,
    })
    portSession(runtime, {
      provider: 'cursor',
      sessionId: 'composer-9',
      filePath: '/tmp/tr-ident/legacy/composer-9.jsonl',
      project: 'cursor',
      costUSD: 0.25,
    })

    const summaries = loadSummaries(runtime)
    expect(summaries).toHaveLength(2)
    expect(summaries[0]!.projectKey).toBe('orphan:cursor')
    expect(summaries[1]!.projectKey).toBe('orphan:opencode')

    const shells = groupSummariesIntoProjects(summaries)
    expect(shells).toHaveLength(2)
    expect(shells.map(s => s.project).sort()).toEqual(['orphan:cursor', 'orphan:opencode'])

    const rows = buildSessionRowsFromSnapshot(snapshot(runtime), { range: FULL_RANGE })
    expect(rows.map(r => r.project).sort()).toEqual(['orphan:cursor', 'orphan:opencode'])
  })

  it('keeps nested checkouts as separate projects', () => {
    const { runtime } = openLedgerFixture()
    portCheckout(runtime)
    portSession(runtime, {
      provider: 'codex',
      sessionId: 'sess-nested',
      filePath: '/tmp/tr-ident/codex/sess-nested.jsonl',
      project: 'subrepo',
      costUSD: 0.5,
      workingDirectory: `${NATIVE}/nested-sub`,
    })

    const shells = groupSummariesIntoProjects(loadSummaries(runtime))
    expect(shells).toHaveLength(2)
    // The display name derives from the canonical path leaf.
    expect(shells.map(s => s.project).sort()).toEqual(['nested-sub', 'watchtower'])
  })

  it('keeps same-leaf checkouts as separate Projects/Spend buckets keyed by canonical path', () => {
    const { runtime } = openLedgerFixture()
    portSession(runtime, {
      provider: 'codex',
      sessionId: 'sess-src-a',
      filePath: '/tmp/tr-ident/same/a.jsonl',
      project: 'src',
      costUSD: 1,
      workingDirectory: '/a/src',
    })
    portSession(runtime, {
      provider: 'codex',
      sessionId: 'sess-src-b',
      filePath: '/tmp/tr-ident/same/b.jsonl',
      project: 'src',
      costUSD: 2,
      workingDirectory: '/b/src',
    })

    const summaries = loadSummaries(runtime)
    expect(summaries).toHaveLength(2)
    expect(summaries[0]!.projectKey).not.toBe(summaries[1]!.projectKey)
    expect(summaries.map(s => s.project)).toEqual(['src', 'src'])

    const rows = buildSessionRowsFromSnapshot(snapshot(runtime), { range: FULL_RANGE })
    expect(rows).toHaveLength(2)
    expect(rows.map(r => r.project)).toEqual(['src', 'src'])
    expect(rows.map(r => r.cost).sort((a, b) => a - b)).toEqual([1, 2])

    const payload = querySpend(runtime)
    expect(payload.flow.projects).toHaveLength(2)
    expect(payload.flow.projects.map(p => p.label)).toEqual(['src', 'src'])
    expect(payload.flow.projects.map(p => p.id).sort()).toEqual(
      [normalizeProjectPathKey('/a/src'), normalizeProjectPathKey('/b/src')].sort(),
    )
  })

  it('shows one project with the summed cost in the Spend section', () => {
    const { runtime } = openLedgerFixture()
    portCheckout(runtime)

    const payload = querySpend(runtime)
    // Node ids are canonical keys; labels keep the leaf.
    expect(payload.flow.projects.map(p => p.id)).toEqual([normalizeProjectPathKey(NATIVE)])
    expect(payload.flow.projects.map(p => p.label)).toEqual(['watchtower'])
    expect(payload.flow.projects[0]!.cost).toBeCloseTo(1.0, 9)
  })

  it('exports one canonical project shell for the mixed-provider checkout', () => {
    const { runtime } = openLedgerFixture()
    portCheckout(runtime)

    const projects = groupSummariesIntoProjects(loadSummaries(runtime))
    expect(projects).toHaveLength(1)
    expect(projects[0]!.project).toBe('watchtower')
    expect(projects[0]!.projectPath).toBe(NATIVE)
    expect(projects[0]!.totalCostUSD).toBeCloseTo(1.0, 9)
    expect(projects[0]!.sessions).toHaveLength(4)
  })

  it('keeps provider and period filters composing with canonical grouping', () => {
    const { runtime } = openLedgerFixture()
    portCheckout(runtime)

    const codexOnly = buildSessionSummariesFromSnapshot(snapshot(runtime), { range: FULL_RANGE, provider: 'codex' })
    expect(codexOnly.map(s => s.sessionId)).toEqual(['sess-b'])
    expect(codexOnly[0]!.project).toBe('watchtower')
  })

  it('unifies case variants on one key while display keeps its original case', () => {
    const { runtime } = openLedgerFixture()
    portSession(runtime, {
      provider: 'opencode',
      sessionId: 'sess-lower',
      filePath: '/tmp/tr-ident/case/sess-lower.jsonl',
      project: 'watchtower',
      costUSD: 0.5,
      workingDirectory: NATIVE,
    })
    portSession(runtime, {
      provider: 'codex',
      sessionId: 'sess-upper',
      filePath: '/tmp/tr-ident/case/sess-upper.jsonl',
      project: 'WATCHTOWER',
      costUSD: 0.5,
      workingDirectory: NATIVE.toUpperCase(),
    })

    const summaries = loadSummaries(runtime)
    expect(summaries).toHaveLength(2)
    expect(summaries[0]!.projectKey).toBe(summaries[1]!.projectKey)
    expect(groupSummariesIntoProjects(summaries)).toHaveLength(1)
  })

  it('folds a linked-worktree session into the main checkout shell', () => {
    const { runtime } = openLedgerFixture()
    portCheckout(runtime)
    portSession(runtime, {
      provider: 'claude',
      sessionId: 'sess-wt',
      filePath: '/tmp/tr-ident/claude/sess-wt.jsonl',
      project: 'watchtower-wt1',
      costUSD: 0.5,
      // Worktree folding already resolved the checkout to main; the exact worktree path travels as the working
      // directory.
      workingDirectory: `${NATIVE}-wt1`,
      canonicalCwd: NATIVE,
    })

    const summaries = loadSummaries(runtime)
    const wt = summaries.find(s => s.sessionId === 'sess-wt')!
    expect(wt.projectKey).toBe(summaries[0]!.projectKey)
    expect(wt.project).toBe('watchtower')
    expect(wt.workingDirectory).toBe(`${NATIVE}-wt1`)

    const shells = groupSummariesIntoProjects(summaries)
    expect(shells).toHaveLength(1)
    expect(shells[0]!.totalCostUSD).toBeCloseTo(1.5, 9)
  })
})

describe('Compare within one project', () => {
  function portProjects(runtime: EngineRuntime): void {
    portSession(runtime, {
      provider: 'codex',
      sessionId: 'sess-a',
      filePath: '/tmp/tr-ident/compare/a.jsonl',
      project: 'src',
      costUSD: 1,
      workingDirectory: '/a/src',
      models: ['model-one', 'model-two'],
    })
    portSession(runtime, {
      provider: 'codex',
      sessionId: 'sess-b',
      filePath: '/tmp/tr-ident/compare/b.jsonl',
      project: 'src',
      costUSD: 5,
      workingDirectory: '/b/src',
      models: ['model-two', 'model-three'],
    })
    portSession(runtime, {
      provider: 'cursor',
      sessionId: 'sess-orphan',
      filePath: '/tmp/tr-ident/compare/orphan.jsonl',
      project: 'cursor',
      costUSD: 0.5,
      models: ['model-one'],
    })
  }

  const keyA = normalizeProjectPathKey('/a/src')
  const keyB = normalizeProjectPathKey('/b/src')
  const totalCost = (payload: ComparePayload): number => payload.models.reduce((sum, model) => sum + model.costUSD, 0)

  it('lists same-leaf checkouts and the orphan bucket as separate projects, whichever is selected', () => {
    const { runtime } = openLedgerFixture()
    portProjects(runtime)
    const all = queryCompare(runtime)
    expect(all.projects).toEqual([
      { key: 'orphan:cursor', name: 'orphan:cursor', path: null, orphanProvider: 'cursor' },
      { key: keyA, name: 'src', path: '/a/src', orphanProvider: null },
      { key: keyB, name: 'src', path: '/b/src', orphanProvider: null },
    ])
    expect(queryCompare(runtime, keyA).projects).toEqual(all.projects)
  })

  it('compares only the models of the selected project and picks its own default pair', () => {
    const { runtime } = openLedgerFixture()
    portProjects(runtime)
    const all = queryCompare(runtime)
    expect(all.models.map(model => [model.model, model.costUSD])).toEqual([
      ['model-two', 6],
      ['model-three', 5],
      ['model-one', 1.5],
    ])

    const first = queryCompare(runtime, keyA)
    expect(first.models.map(model => [model.model, model.costUSD])).toEqual([
      ['model-one', 1],
      ['model-two', 1],
    ])
    expect(first.report?.modelA.model).toBe('model-one')
    expect(first.report?.modelB.model).toBe('model-two')
    expect(first.report?.categories.reduce((sum, row) => sum + row.turnsA + row.turnsB, 0)).toBe(2)
  })

  it('has no report for a project with one model or none', () => {
    const { runtime } = openLedgerFixture()
    portProjects(runtime)
    const orphan = queryCompare(runtime, 'orphan:cursor')
    expect(orphan.models.map(model => model.model)).toEqual(['model-one'])
    expect(orphan.report).toBeNull()
    expect(queryCompare(runtime, '/gone')).toMatchObject({ models: [], report: null })
  })

  it('costs a project like Spend does, with an alias and a price override applied', () => {
    const { runtime } = openLedgerFixture()
    portProjects(runtime)
    runtime.runSync(
      Effect.gen(function* () {
        const config = yield* LedgerConfig
        yield* config.setModelAlias('model-one', 'priced-model')
        yield* config.setPriceOverride('priced-model', { inputPricePerMillion: 1000, outputPricePerMillion: 2000 })
      }),
    )
    const spend = querySpend(runtime)
    expect(totalCost(queryCompare(runtime, keyA))).not.toBeCloseTo(2, 6)
    expect(spend.flow.projects).toHaveLength(3)
    for (const project of spend.flow.projects)
      expect(totalCost(queryCompare(runtime, project.id))).toBeCloseTo(project.cost, 9)
  })
})
