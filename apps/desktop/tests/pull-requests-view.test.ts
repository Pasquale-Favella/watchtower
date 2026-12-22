import { queryModelsView } from '@watchtower/core/application/queries/models-query'
import { queryPullRequestsView } from '@watchtower/core/application/queries/pull-requests-query'
import { LedgerConfig, LedgerIngest } from '@watchtower/core/ports/repository'
import type { CachedFile } from '@watchtower/infrastructure/ingestion/session-cache'
import { calculateCost } from '@watchtower/infrastructure/pricing/models'
import type { EngineRuntime } from '@watchtower/infrastructure/runtime/engine-runtime'
import {
  buildFixtureCachedCall,
  buildFixtureCachedFile,
  buildFixtureCachedTurn,
} from '@watchtower/infrastructure/testing/fixtures/cached-file'
import { atTime, openLedgerFixture, viewInputs } from '@watchtower/infrastructure/testing/fixtures/ledger-runtime'
import type { ModelsPayload } from '@watchtower/shared/schemas/models'
import type { PortInput } from '@watchtower/shared/schemas/port'
import type { PullRequestsPayload } from '@watchtower/shared/schemas/pull-requests'
import * as Effect from 'effect/Effect'
import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it } from 'vitest'

import {
  payloadSpan,
  sessionWord,
  spanLabel,
  summarizePullRequests,
} from '../src/renderer/features/pull-requests/lib.js'
import { PullRequestStatus } from '../src/renderer/features/pull-requests/PullRequestStatus.js'

const PR_A = 'https://github.com/acme/repo/pull/12'
const PR_B = 'https://github.com/acme/repo/pull/34'
const PR_C = 'https://github.com/acme/repo/pull/56'
const PR_D = 'https://github.com/acme/repo/pull/78'

type PrSessionSpec = {
  provider: string
  localDate: string
  prLinks: string[]
  turnCosts: Array<{ cost: number; prRefs?: string[] }>
  /** Defaults to the fixture's `demo-model`. */
  model?: string
}

function portIn(runtime: EngineRuntime, input: PortInput): void {
  runtime.runSync(Effect.flatMap(LedgerIngest, ingest => ingest.portIn(input)))
}

function queryPullRequests(
  runtime: EngineRuntime,
  scope: Parameters<typeof viewInputs>[0],
  now: Date,
): PullRequestsPayload {
  return runtime.runSync(atTime(queryPullRequestsView(viewInputs(scope)), now))
}

function queryModels(runtime: EngineRuntime, scope: Parameters<typeof viewInputs>[0], now: Date): ModelsPayload {
  return runtime.runSync(atTime(queryModelsView(viewInputs(scope)), now))
}

function setModelAlias(runtime: EngineRuntime, model: string, aliasOf: string): void {
  runtime.runSync(Effect.flatMap(LedgerConfig, config => config.setModelAlias(model, aliasOf)))
}

function setPriceOverride(
  runtime: EngineRuntime,
  model: string,
  override: { inputPricePerMillion: number; outputPricePerMillion: number },
): void {
  runtime.runSync(Effect.flatMap(LedgerConfig, config => config.setPriceOverride(model, override)))
}

function prCachedFile(index: number, opts: PrSessionSpec): CachedFile {
  const noon = new Date(`${opts.localDate}T12:00:00`).toISOString()
  const turns = opts.turnCosts.map((turn, turnIndex) => {
    const base = buildFixtureCachedCall(index * 10 + turnIndex)
    const call = {
      ...base,
      provider: opts.provider,
      model: opts.model ?? base.model,
      costUSD: turn.cost,
      timestamp: noon,
    }
    return buildFixtureCachedTurn(index * 10 + turnIndex, `task ${index}-${turnIndex}`, {
      sessionId: `sess-${index}`,
      timestamp: noon,
      calls: [call],
      ...(turn.prRefs ? { prRefs: turn.prRefs } : {}),
    })
  })
  return buildFixtureCachedFile({ canonicalProjectName: 'demo', title: '', prLinks: opts.prLinks, turns })
}

function prPort(runtime: EngineRuntime, specs: PrSessionSpec[]): void {
  specs.forEach((spec, i) => {
    portIn(runtime, {
      provider: spec.provider,
      envFingerprint: 'env-demo',
      filePath: `/cache/${spec.provider}/sess-${i}.jsonl`,
      verdict: 'new',
      cachedFile: prCachedFile(i, spec),
    })
  })
}

const PR_SPECS: PrSessionSpec[] = [
  { provider: 'claude', localDate: '2026-07-10', prLinks: [PR_A], turnCosts: [{ cost: 10, prRefs: [PR_A] }] },
  { provider: 'opencode', localDate: '2026-07-20', prLinks: [PR_A], turnCosts: [{ cost: 5, prRefs: [PR_A] }] },
  { provider: 'claude', localDate: '2026-08-01', prLinks: [PR_B], turnCosts: [{ cost: 8, prRefs: [PR_B] }] },
  // Legacy session: prLinks without per-turn refs.
  { provider: 'claude', localDate: '2026-07-15', prLinks: [PR_C], turnCosts: [{ cost: 3 }] },
  // An unattributed lead-in turn, then an attributed one.
  {
    provider: 'claude',
    localDate: '2026-07-25',
    prLinks: [PR_D],
    turnCosts: [{ cost: 2 }, { cost: 3, prRefs: [PR_D] }],
  },
]

describe('queryPullRequestsView (aggregation seam scope)', () => {
  it('aggregates turn-by-turn spend per PR and keeps legacy estimates', () => {
    const { runtime } = openLedgerFixture()
    prPort(runtime, PR_SPECS)
    const payload = queryPullRequests(runtime, { period: 'lifetime' }, new Date(2026, 7, 6))

    expect(payload.rows.map(r => r.label)).toEqual(['acme/repo#12', 'acme/repo#34', 'acme/repo#56', 'acme/repo#78'])
    const prA = payload.rows.find(r => r.url === PR_A)!
    expect(prA.cost).toBe(15)
    expect(prA.sessions).toBe(2)
    expect(prA.calls).toBe(2)
    // A legacy session is kept as an estimate without a category breakdown.
    const prC = payload.rows.find(r => r.url === PR_C)!
    expect(prC.cost).toBe(3)
    expect(prC.categories).toBeUndefined()
    expect(payload.attributedCost).toBe(payload.rows.reduce((sum, r) => sum + r.cost, 0))
    expect(payload.attributedCost).toBe(15 + 8 + 3 + 3)
    expect(payload.unattributedCost).toBe(2)
    expect(payload.distinctCost).toBe(payload.attributedCost + payload.unattributedCost)
  })

  it('filters to a single provider at query time', () => {
    const { runtime } = openLedgerFixture()
    prPort(runtime, PR_SPECS)
    const payload = queryPullRequests(runtime, { period: 'lifetime', provider: 'claude' }, new Date(2026, 7, 6))
    expect(payload.rows.map(r => r.url)).toEqual([PR_A, PR_B, PR_C, PR_D])
    const prA = payload.rows.find(r => r.url === PR_A)!
    expect(prA.cost).toBe(10)
  })

  it('honours an explicit custom range over the period', () => {
    const { runtime } = openLedgerFixture()
    prPort(runtime, PR_SPECS)
    const payload = queryPullRequests(
      runtime,
      {
        period: 'lifetime',
        range: { since: '2026-07-15', until: '2026-07-31' },
      },
      new Date(2026, 6, 20),
    )
    expect(payload.rows.map(r => r.url)).toEqual([PR_A, PR_C, PR_D])
    const prA = payload.rows.find(r => r.url === PR_A)!
    expect(prA.cost).toBe(5)
  })

  it('scopes the today period to the current local date', () => {
    const { runtime } = openLedgerFixture()
    prPort(runtime, PR_SPECS)
    const payload = queryPullRequests(runtime, { period: 'today' }, new Date(2026, 6, 20, 9))
    expect(payload.rows.map(r => r.url)).toEqual([PR_A])
    expect(payload.rows[0]!.cost).toBe(5)
  })

  it('returns an empty payload for an empty ledger', () => {
    const { runtime } = openLedgerFixture()
    const payload = queryPullRequests(runtime, { period: 'lifetime' }, new Date(2026, 6, 20))
    expect(payload).toEqual({
      rows: [],
      distinctCost: 0,
      distinctSessions: 0,
      subagentSessions: 0,
      attributedCost: 0,
      unattributedCost: 0,
    })
  })

  it('an Alias reprices PR rows with no rescan and names its raw feeders', () => {
    const { runtime } = openLedgerFixture()
    prPort(runtime, [
      { provider: 'claude', localDate: '2026-07-10', prLinks: [PR_A], turnCosts: [{ cost: 0, prRefs: [PR_A] }] },
    ])
    setModelAlias(runtime, 'demo-model', 'claude-sonnet-4-6')

    const payload = queryPullRequests(runtime, { period: 'lifetime' }, new Date(2026, 7, 6))
    // Fixture usage: 100 in / 50 out / 20 cache-read, repriced at the target's rates.
    const expected = calculateCost('claude-sonnet-4-6', 100, 50, 0, 20, 0, 'standard')
    expect(expected).toBeGreaterThan(0)
    expect(payload.rows).toHaveLength(1)
    expect(payload.rows[0]!.cost).toBeCloseTo(expected, 9)
    expect(payload.attributedCost).toBeCloseTo(expected, 9)
    expect(payload.distinctCost).toBeCloseTo(expected, 9)
    // The Models lens must agree on the money.
    const models = queryModels(runtime, { period: 'lifetime' }, new Date(2026, 7, 6))
    expect(models.byModel[0]!.costUSD).toBeCloseTo(expected, 9)
    expect(models.byModel[0]!.sourceModels).toEqual(['demo-model'])
    expect(payload.rows[0]!.modelProvenance).toEqual({
      [models.byModel[0]!.modelDisplayName]: ['demo-model'],
    })
  })

  it('a Price override on the effective model wins in the PR section too', () => {
    const { runtime } = openLedgerFixture()
    prPort(runtime, [
      { provider: 'claude', localDate: '2026-07-10', prLinks: [PR_A], turnCosts: [{ cost: 0, prRefs: [PR_A] }] },
    ])
    setModelAlias(runtime, 'demo-model', 'claude-sonnet-4-6')
    setPriceOverride(runtime, 'claude-sonnet-4-6', { inputPricePerMillion: 3, outputPricePerMillion: 15 })

    // Fixture usage: 100 in @ $3/M + 50 out @ $15/M (input and output only, like the Models lens).
    const expected = (100 / 1_000_000) * 3 + (50 / 1_000_000) * 15
    const payload = queryPullRequests(runtime, { period: 'lifetime' }, new Date(2026, 7, 6))
    expect(payload.rows[0]!.cost).toBeCloseTo(expected, 9)
    expect(payload.attributedCost).toBeCloseTo(expected, 9)
  })

  it('unaliased PR rows carry no provenance', () => {
    const { runtime } = openLedgerFixture()
    prPort(runtime, PR_SPECS)
    const payload = queryPullRequests(runtime, { period: 'lifetime' }, new Date(2026, 7, 6))
    for (const row of payload.rows) expect(row.modelProvenance).toBeUndefined()
  })

  it('an Alias on the bare name reprices variant-spelled PR calls', () => {
    const { runtime } = openLedgerFixture()
    prPort(runtime, [
      {
        provider: 'opencode',
        localDate: '2026-07-10',
        prLinks: [PR_A],
        turnCosts: [{ cost: 0, prRefs: [PR_A] }],
        model: 'Opencode/Demo-Model@20250929',
      },
    ])
    setModelAlias(runtime, 'demo-model', 'claude-sonnet-4-6')

    // Fixture usage: 100 in / 50 out / 20 cache-read, repriced at the target's rates.
    const expected = calculateCost('claude-sonnet-4-6', 100, 50, 0, 20, 0, 'standard')
    expect(expected).toBeGreaterThan(0)
    const payload = queryPullRequests(runtime, { period: 'lifetime' }, new Date(2026, 7, 6))
    expect(payload.rows).toHaveLength(1)
    expect(payload.rows[0]!.cost).toBeCloseTo(expected, 9)
    expect(payload.attributedCost).toBeCloseTo(expected, 9)
    const models = queryModels(runtime, { period: 'lifetime' }, new Date(2026, 7, 6))
    expect(models.byModel[0]!.costUSD).toBeCloseTo(expected, 9)
    expect(payload.rows[0]!.modelProvenance).toEqual({
      [models.byModel[0]!.modelDisplayName]: ['Opencode/Demo-Model@20250929'],
    })
  })
})

describe('pull request forge status', () => {
  const summary = {
    number: 12,
    title: 'Add export',
    url: PR_A,
    state: 'merged' as const,
    isDraft: false,
    author: null,
    headRefName: 'feature',
    baseRefName: 'main',
    updatedAt: '2026-07-11T12:00:00Z',
    additions: 40,
    deletions: 2,
    reviewDecision: '',
  }
  const render = (remote: Parameters<typeof PullRequestStatus>[0]['remote']) =>
    renderToStaticMarkup(createElement(PullRequestStatus, { remote, onCheck: () => {} }))

  it('offers the check, then shows what the forge answered', () => {
    expect(render(null)).toContain('Check status</button>')
    const markup = render({ _tag: 'Ready', data: summary, refreshing: false, staleError: null })
    expect(markup).toContain('Add export')
    expect(markup).toContain('Merged')
    expect(markup).toContain('+40')
  })

  it('shows a failure with a way to try again', () => {
    const markup = render({ _tag: 'Failed', error: { kind: 'failed', message: 'Not signed in to this forge.' } })
    expect(markup).toContain('Not signed in to this forge.')
    expect(markup).toContain('Check again')
  })
})

describe('pullRequests lib helpers', () => {
  it('collapses a same-day PR to a single date label', () => {
    expect(spanLabel('2026-07-01T10:00:00Z', '2026-07-01T18:00:00Z')).toBe('Jul 1')
  })

  it('joins multi-day spans with a plain hyphen', () => {
    expect(spanLabel('2026-07-01T10:00:00Z', '2026-07-03T18:00:00Z')).toBe('Jul 1 - Jul 3')
  })

  it('renders a dash when both timestamps are unparseable', () => {
    expect(spanLabel('', '')).toBe('—')
  })

  it('pluralizes the session word', () => {
    expect(sessionWord(1)).toBe('session')
    expect(sessionWord(2)).toBe('sessions')
  })

  it('reconciles the attributed spend to the visible rows', () => {
    const rows = [
      {
        url: PR_A,
        label: 'acme/repo#12',
        cost: 15.006,
        sessions: 2,
        calls: 2,
        firstStarted: 'x',
        lastEnded: 'y',
        models: [],
      },
      {
        url: PR_B,
        label: 'acme/repo#34',
        cost: 8,
        sessions: 1,
        calls: 1,
        firstStarted: 'x',
        lastEnded: 'y',
        models: [],
      },
    ]
    expect(summarizePullRequests(rows).count).toBe(2)
    expect(summarizePullRequests(rows).attributedCost).toBeCloseTo(23.01, 2)
    expect(summarizePullRequests([])).toEqual({ attributedCost: 0, count: 0 })
  })

  it('spans the payload from the earliest start to the latest end', () => {
    const rows = [
      {
        url: PR_A,
        label: 'acme/repo#12',
        cost: 15,
        sessions: 2,
        calls: 2,
        firstStarted: '2026-07-10T12:00:00.000Z',
        lastEnded: '2026-07-11T12:00:00.000Z',
        models: [],
      },
      {
        url: PR_B,
        label: 'acme/repo#34',
        cost: 8,
        sessions: 1,
        calls: 1,
        firstStarted: '2026-07-20T12:00:00.000Z',
        lastEnded: '2026-07-20T18:00:00.000Z',
        models: [],
      },
    ]
    expect(payloadSpan(rows)).toBe('Jul 10 - Jul 20')
    expect(payloadSpan([rows[1]!])).toBe('Jul 20')
    expect(payloadSpan([])).toBe('—')
  })
})
