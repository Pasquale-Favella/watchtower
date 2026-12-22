// Offline: every case drives the real write-through path (`refreshPricingNowEffect`) with a hand-written payload, so
// the module-level pricing cache is rebuilt per test.

import { execFileSync } from 'node:child_process'
import { mkdtempSync, readFileSync, writeFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import * as NodeFileSystem from '@effect/platform-node/NodeFileSystem'
import { queryModelsView } from '@watchtower/core/application/queries/models-query'
import { LedgerConfig, LedgerIngest } from '@watchtower/core/ports/repository'
import { HttpFetch } from '@watchtower/infrastructure/ingestion/fetch-utils'
import * as Models from '@watchtower/infrastructure/pricing/models'
import { calculateCost, type ModelCosts } from '@watchtower/infrastructure/pricing/models'
import {
  buildFixtureCachedCall,
  buildFixtureCachedFile,
  buildFixtureCachedTurn,
} from '@watchtower/infrastructure/testing/fixtures/cached-file'
import { atTime, openLedgerFixture, viewInputs } from '@watchtower/infrastructure/testing/fixtures/ledger-runtime'
import { appConfigWithValues } from '@watchtower/infrastructure/testing/support/app-config'
import type { ModelsConfig, ModelsPayload } from '@watchtower/shared/schemas/models'
import type { OverviewScope } from '@watchtower/shared/schemas/overview'
import * as Effect from 'effect/Effect'
import { afterEach, describe, expect, it, vi } from 'vitest'

import { isAuditEstimated } from '../src/renderer/platform/lib/models.js'

const BUNDLER = createRequire(import.meta.url).resolve('@watchtower/infrastructure/scripts/bundle-litellm.mjs')
const SNAPSHOT_MODULE = '@watchtower/infrastructure/pricing/data/litellm-snapshot.json'
const VIEW_NOW = new Date(2026, 6, 15)

type TestRuntime = ReturnType<typeof openLedgerFixture>['runtime']

function modelsView(runtime: TestRuntime, scope: OverviewScope = { period: 'lifetime' }): ModelsPayload {
  return runtime.runSync(atTime(queryModelsView(viewInputs(scope)), VIEW_NOW))
}

function portModelsCall(runtime: TestRuntime, provider: string, call: ReturnType<typeof buildFixtureCachedCall>): void {
  const iso = call.timestamp
  const turn = buildFixtureCachedTurn(0, 'pricing seam', {
    sessionId: 'sess-pricing-seam',
    timestamp: iso,
    calls: [call],
  })
  runtime.runSync(
    Effect.flatMap(LedgerIngest, ingest =>
      ingest.portIn({
        provider,
        envFingerprint: 'env-demo',
        filePath: `/cache/${provider}/sess-pricing-seam.jsonl`,
        verdict: 'new',
        cachedFile: buildFixtureCachedFile({ canonicalProjectName: 'demo-project', title: '', turns: [turn] }),
      }),
    ),
  )
}

function setModelsConfig(runtime: TestRuntime, config: ModelsConfig): void {
  runtime.runSync(
    Effect.flatMap(LedgerConfig, ledgerConfig =>
      Effect.gen(function* () {
        for (const alias of config.aliases) yield* ledgerConfig.setModelAlias(alias.model, alias.aliasOf)
        for (const override of config.overrides) {
          yield* ledgerConfig.setPriceOverride(override.model, {
            inputPricePerMillion: override.inputPricePerMillion,
            outputPricePerMillion: override.outputPricePerMillion,
          })
        }
      }),
    ),
  )
}

function freshCacheDir(): string {
  const dir = mkdtempSync(join(tmpdir(), 'tr-price-seams-'))
  process.env['WATCHTOWER_CACHE_DIR'] = dir
  return dir
}

function okResponse(body: unknown): Response {
  return new Response(JSON.stringify(body), { status: 200 })
}

function fakeFetchOk(data: unknown): typeof fetch {
  return (async () => okResponse(data)) as unknown as typeof fetch
}

afterEach(() => {
  delete process.env['WATCHTOWER_CACHE_DIR']
})

/** Uses the refresh path, not `loadPricingEffect`: its disk-cache read would let a leftover file decide the answer. */
async function pricedBy(upstream: Record<string, unknown>): Promise<typeof Models> {
  freshCacheDir()
  const fresh = await import('@watchtower/infrastructure/pricing/models')
  await Effect.runPromise(
    fresh
      .refreshPricingNowEffect()
      .pipe(
        Effect.provide(HttpFetch.layerWithFetch(fakeFetchOk(upstream))),
        Effect.provide(appConfigWithValues({ vercelGatewayApiKey: null, pricingCacheTtlMs: Infinity })),
        Effect.provide(NodeFileSystem.layer),
      ),
  )
  return fresh
}

function costsOrThrow(m: typeof Models, model: string): ModelCosts {
  const costs = m.getModelCosts(model)
  if (costs === null) throw new Error(`${model} should resolve`)
  return costs
}

/** Copies, so `toEqual` compares rates: `getModelCosts` hands back a shared card. */
function rates(costs: ModelCosts): ModelCosts {
  return { ...costs }
}

describe('a cache rate the source omits is read, not guessed', () => {
  it('vendor data with a null cache-write rate resolves to exactly 0', async () => {
    // gpt-4o publishes no cache-write rate, and OpenAI caching has no write premium, so the rate is 0 and not input x
    // 1.25.
    const m = await pricedBy({
      'gpt-4o': {
        input_cost_per_token: 2.5e-6,
        output_cost_per_token: 1e-5,
        cache_read_input_token_cost: 1.25e-6,
        // cache_creation_input_token_cost deliberately absent.
      },
    })
    const costs = costsOrThrow(m, 'gpt-4o')
    expect(costs.inputCostPerToken).toBe(2.5e-6)
    expect(costs.outputCostPerToken).toBe(1e-5)
    expect(costs.cacheReadCostPerToken).toBe(1.25e-6)
    expect(costs.cacheWriteCostPerToken).toBe(0)
  })

  it('the same omission costs nothing, because the rate it used to invent was money', async () => {
    // Asserted as a cost, the number a user would be shown.
    const m = await pricedBy({
      'gpt-4o': { input_cost_per_token: 2.5e-6, output_cost_per_token: 1e-5, cache_read_input_token_cost: 1.25e-6 },
    })
    expect(m.calculateCost('gpt-4o', 1_000_000, 0, 1_000_000, 1_000_000, 0)).toBeCloseTo(2.5 + 1.25, 9)
  })

  it('a null cache-READ rate is likewise 0, not 0.1x input', async () => {
    const m = await pricedBy({
      'seam-read-only-model': { input_cost_per_token: 4e-6, output_cost_per_token: 8e-6 },
    })
    const costs = costsOrThrow(m, 'seam-read-only-model')
    expect(costs.cacheReadCostPerToken).toBe(0)
    expect(costs.cacheWriteCostPerToken).toBe(0)
  })

  it('an explicit rate is still used verbatim on the vendor path', async () => {
    // 0 is the reading of an absent rate only; a published one is kept.
    const m = await pricedBy({
      'claude-opus-4-6': {
        input_cost_per_token: 5e-6,
        output_cost_per_token: 25e-6,
        cache_creation_input_token_cost: 6.25e-6,
        cache_read_input_token_cost: 5e-7,
      },
    })
    const costs = costsOrThrow(m, 'claude-opus-4-6')
    expect(costs.cacheWriteCostPerToken).toBe(6.25e-6)
    expect(costs.cacheReadCostPerToken).toBe(5e-7)
  })

  it('the hand-maintained gap-fill path still derives 1.25x / 0.1x', async () => {
    // pricing-fallback.json rows that state only input and output get derived cache rates. That table is the last
    // resort, so the fetch is empty.
    const m = await pricedBy({})
    // States input and output but omits both cache rates.
    const costs = costsOrThrow(m, 'qwen-flash')
    expect(costs.cacheWriteCostPerToken).toBeCloseTo(costs.inputCostPerToken * 1.25, 18)
    expect(costs.cacheReadCostPerToken).toBeCloseTo(costs.inputCostPerToken * 0.1, 18)
    expect(costs.cacheReadCostPerToken).toBeGreaterThan(0)
  })

  it('an override with no stated cache rate keeps the 1.25x / 0.1x derivation', async () => {
    // Config rates are USD per million, so the derived numbers carry float residue.
    const m = await pricedBy({})
    m.setPriceOverrides({ 'seam-override-model': { input: 4, output: 20 } })
    const costs = costsOrThrow(m, 'seam-override-model')
    expect(costs.inputCostPerToken).toBe(4e-6)
    expect(costs.outputCostPerToken).toBe(20e-6)
    expect(costs.cacheWriteCostPerToken).toBeCloseTo(5e-6, 15) // 4 x 1.25
    expect(costs.cacheReadCostPerToken).toBeCloseTo(4e-7, 15) // 4 x 0.1
    m.setPriceOverrides({})
  })
})

describe('context-window tiered pricing', () => {
  // Keyed on xAI's own spelling: a tier row carries absolute rates and must not reach a re-hoster's spelling. Below
  // 200k: $2/M in, $0.50/M cached, $6/M out; from 200k: $4/M, $1/M, $12/M (docs.x.ai/developers/models/grok-4.6).
  const GROK_BASE = { input_cost_per_token: 2e-6, output_cost_per_token: 6e-6, cache_read_input_token_cost: 5e-7 }
  const TIER_THRESHOLD = 200_000
  const XAI = 'xai/grok-4.6'

  function grokUpstream(): Record<string, unknown> {
    return {
      [XAI]: GROK_BASE,
      'grok-4.5': { input_cost_per_token: 2e-6, output_cost_per_token: 6e-6 },
    }
  }

  it('bills the base rate below the threshold and the premium rate above it', async () => {
    const m = await pricedBy(grokUpstream())
    const low = m.calculateCost(XAI, 1_000, 100, 0, 0, 0)
    expect(low).toBeCloseTo(1_000 * 2e-6 + 100 * 6e-6, 12)
    const high = m.calculateCost(XAI, 250_000, 100, 0, 0, 0)
    expect(high).toBeCloseTo(250_000 * 4e-6 + 100 * 1.2e-5, 12)
  })

  it('the threshold is inclusive, and the boundary is exact in both directions', async () => {
    // xAI bills the higher rate once the prompt reaches 200k, so exactly 200,000 is premium. LiteLLM's field name
    // (`*_above_200k_tokens`) reads the other way.
    const m = await pricedBy(grokUpstream())
    const just_below = m.calculateCost(XAI, TIER_THRESHOLD - 1, 0, 0, 0, 0)
    const exactly_at = m.calculateCost(XAI, TIER_THRESHOLD, 0, 0, 0, 0)
    const just_above = m.calculateCost(XAI, TIER_THRESHOLD + 1, 0, 0, 0, 0)
    expect(just_below).toBeCloseTo((TIER_THRESHOLD - 1) * 2e-6, 12)
    expect(exactly_at).toBeCloseTo(TIER_THRESHOLD * 4e-6, 12)
    expect(just_above).toBeCloseTo((TIER_THRESHOLD + 1) * 4e-6, 12)
    // A 2x jump across one token of prompt is the vendor's published tier, not
    // a rounding artefact: the two rates must actually differ.
    expect(exactly_at / just_below).toBeGreaterThan(1.9)
  })

  it('the discriminator is PROMPT tokens: input plus cache-read', async () => {
    // xAI counts a prompt as input plus cached input, so cache reads can cross the threshold.
    const m = await pricedBy(grokUpstream())
    const under = m.calculateCost(XAI, 150_000, 0, 0, 40_000, 0)
    expect(under).toBeCloseTo(150_000 * 2e-6 + 40_000 * 5e-7, 12)
    const over = m.calculateCost(XAI, 150_000, 0, 0, 60_000, 0)
    expect(over).toBeCloseTo(150_000 * 4e-6 + 60_000 * 1e-6, 12)
  })

  it('cache-WRITE tokens count toward the prompt too', async () => {
    // Cache-write tokens fill the same context window, so they count toward the threshold even though xAI publishes no
    // rate for them.
    const m = await pricedBy({
      ...grokUpstream(),
      'xai/grok-4.6': { ...GROK_BASE, cache_creation_input_token_cost: 3e-6 },
    })
    // 190k fresh input is under; with 20k of cache writes the prompt is 210k and over.
    const under = m.calculateCost(XAI, 190_000, 0, 0, 0, 0)
    expect(under).toBeCloseTo(190_000 * 2e-6, 12)
    const over = m.calculateCost(XAI, 190_000, 0, 20_000, 0, 0)
    expect(over).toBeCloseTo(190_000 * 4e-6 + 20_000 * 3e-6, 12)
    // More than the same count at the base rates.
    expect(over).toBeGreaterThan(190_000 * 2e-6 + 20_000 * 3e-6)
  })

  it('a tier applies to every field the vendor repriced, including the cache read', async () => {
    const m = await pricedBy(grokUpstream())
    const cost = m.calculateCost(XAI, 0, 0, 0, 250_000, 0)
    expect(cost).toBeCloseTo(250_000 * 1e-6, 12)
    // The tier covers cache reads too, not only input.
    expect(cost).toBeGreaterThan(250_000 * 5e-7)
  })

  it('a tier rule never substitutes a re-hoster card with a first-party one', async () => {
    // A tier supplies absolute rates, so it must match one vendor's own spelling; a re-hoster keeps the card it
    // published. Azure's own above-200k numbers equal xAI's, so the re-hoster without such terms is what pins the rule.
    const m = await pricedBy({
      [XAI]: GROK_BASE,
      'azure_ai/grok-4.6': {
        input_cost_per_token: 1.25e-6,
        output_cost_per_token: 6e-6,
        cache_read_input_token_cost: 5e-7,
      },
      // Not an upstream key: the stripped alias of whichever re-hoster sorts first, here Azure.
      'grok-4.6': { input_cost_per_token: 1.25e-6, output_cost_per_token: 6e-6, cache_read_input_token_cost: 5e-7 },
      'us.xai.grok-4.6': {
        input_cost_per_token: 2.2e-6,
        output_cost_per_token: 6.6e-6,
        cache_read_input_token_cost: 5.5e-7,
      },
    })
    // xAI's own row: the tier applies.
    expect(m.calculateCost(XAI, 250_000, 0, 0, 0, 0)).toBeCloseTo(250_000 * 4e-6, 12)
    // Azure has its own tier row: $1.25/M below the threshold, $4/M above it.
    expect(m.calculateCost('azure_ai/grok-4.6', 199_999, 0, 0, 0, 0)).toBeCloseTo(199_999 * 1.25e-6, 12)
    expect(m.calculateCost('azure_ai/grok-4.6', 250_000, 0, 0, 0, 0)).toBeCloseTo(250_000 * 4e-6, 12)
    // A bare alias does not say which vendor published it, so it is never tiered (ADR 0033).
    expect(m.calculateCost('grok-4.6', 199_999, 0, 0, 0, 0)).toBeCloseTo(199_999 * 1.25e-6, 12)
    expect(m.calculateCost('grok-4.6', 250_000, 0, 0, 0, 0)).toBeCloseTo(250_000 * 1.25e-6, 12)
    // Publishes no above-200k terms, so it stays flat.
    for (const prompt of [199_999, 250_000, 1_000_000]) {
      expect(m.calculateCost('us.xai.grok-4.6', prompt, 0, 0, 0, 0)).toBeCloseTo(prompt * 2.2e-6, 12)
    }
  })

  it('a re-hoster with its own tier terms is tiered on THOSE, not the vendor’s', async () => {
    // The re-hoster's short-context rate differs from the first party's, so a rule reaching across the prefix would
    // show.
    const m = await pricedBy({
      [XAI]: GROK_BASE,
      'azure_ai/grok-4.6': {
        input_cost_per_token: 1.25e-6,
        output_cost_per_token: 6e-6,
        cache_read_input_token_cost: 5e-7,
      },
    })
    // Below the threshold the re-hoster's own short-context rate bills.
    expect(m.calculateCost('azure_ai/grok-4.6', 1_000, 0, 0, 0, 0)).toBeCloseTo(1_000 * 1.25e-6, 12)
    expect(m.calculateCost('azure_ai/grok-4.6', 250_000, 0, 0, 0, 0)).toBeCloseTo(250_000 * 4e-6, 12)
    // A leaked xAI card would read $2/M here.
    expect(m.calculateCost('azure_ai/grok-4.6', 1_000, 0, 0, 0, 0)).not.toBeCloseTo(1_000 * 2e-6, 12)
  })

  it('a pinned spelling of the tiered vendor id still matches its rule', async () => {
    // `@pin` and dated spellings of the vendor's own id are still tiered.
    const m = await pricedBy(grokUpstream())
    expect(m.calculateCost('xai/grok-4.6@20260420', 250_000, 0, 0, 0, 0)).toBeCloseTo(250_000 * 4e-6, 12)
  })

  it('an Alias that renames a model ONTO a tiered spelling is still tiered', async () => {
    // An Alias states that an id is that model, so it still reaches the rule.
    const m = await pricedBy(grokUpstream())
    m.setModelAliases({ 'my-proxy-alias': XAI })
    expect(m.calculateCost('my-proxy-alias', 250_000, 0, 0, 0, 0)).toBeCloseTo(250_000 * 4e-6, 12)
    m.setModelAliases({})
  })

  it('an EXACT user Price override beats the built-in tier', async () => {
    const m = await pricedBy(grokUpstream())
    m.setPriceOverrides({ [XAI]: { input: 3, output: 9 } })
    const overridden = m.calculateCost(XAI, 250_000, 100, 0, 0, 0)
    expect(overridden).toBeCloseTo(250_000 * 3e-6 + 100 * 9e-6, 12)
    // Neither the tier's rate nor the base card's.
    expect(overridden).not.toBeCloseTo(250_000 * 4e-6 + 100 * 1.2e-5, 12)
    expect(overridden).not.toBeCloseTo(250_000 * 2e-6 + 100 * 6e-6, 12)
    m.setPriceOverrides({})
  })

  it('a model with no rule is bit-identical to a flat rate card', async () => {
    const m = await pricedBy(grokUpstream())
    // grok-4.5 has no tier row, so it stays flat at any prompt size.
    for (const input of [0, 1_000, 199_999, 200_000, 500_000, 1_000_000]) {
      expect(m.calculateCost('grok-4.5', input, 10, 0, 0, 0)).toBeCloseTo(input * 2e-6 + 10 * 6e-6, 12)
    }
  })

  it('the fast multiplier still applies on top of a tier', async () => {
    const m = await pricedBy({ [XAI]: { ...GROK_BASE, provider_specific_entry: { fast: 3 } } })
    const standard = m.calculateCost(XAI, 250_000, 0, 0, 0, 0, 'standard')
    const fast = m.calculateCost(XAI, 250_000, 0, 0, 0, 0, 'fast')
    expect(fast).toBeCloseTo(standard * 3, 12)
  })

  it('a non-finite or negative token count cannot reach a threshold', async () => {
    const m = await pricedBy(grokUpstream())
    // Clamped before the comparison, so these price as zero, not NaN or a premium.
    expect(m.calculateCost(XAI, Number.NaN, Number.NaN, 0, 0, 0)).toBe(0)
    expect(m.calculateCost(XAI, -1_000, -1_000, 0, 0, 0)).toBe(0)
    expect(m.calculateCost(XAI, Number.POSITIVE_INFINITY, 0, 0, 0, 0)).toBe(0)
  })
})

describe('routed model ids resolve through their peeled candidates', () => {
  // These names are absent from the committed bundle, which would otherwise answer first.
  const BASE = { input_cost_per_token: 3e-7, output_cost_per_token: 1.2e-6 }

  it('a two-hop routed id resolves to the same rates as its bare form', async () => {
    const m = await pricedBy({ 'seam-two-hop': BASE })
    const bare = rates(costsOrThrow(m, 'seam-two-hop'))
    // Both router and vendor are peeled, because `anthropic/` is a known segment.
    expect(rates(costsOrThrow(m, 'openrouter/anthropic/seam-two-hop'))).toEqual(bare)
  })

  it('a three-hop path-style id resolves too', async () => {
    // The Fireworks shape sessions report: `accounts/fireworks/models/<slug>`.
    const m = await pricedBy({ 'seam-three-hop': BASE })
    expect(rates(costsOrThrow(m, 'accounts/fireworks/models/seam-three-hop'))).toEqual(
      rates(costsOrThrow(m, 'seam-three-hop')),
    )
  })

  it('a Bedrock-style single hop still resolves, as it always did', async () => {
    const m = await pricedBy({ 'seam-single-hop': { input_cost_per_token: 2.5e-6, output_cost_per_token: 1e-5 } })
    expect(rates(costsOrThrow(m, 'bedrock/seam-single-hop'))).toEqual(rates(costsOrThrow(m, 'seam-single-hop')))
  })

  it('a model that already resolved resolves identically', async () => {
    // Each must land on its own card, not on a shorter key.
    const m = await pricedBy({
      'gpt-5': { input_cost_per_token: 1e-5, output_cost_per_token: 4e-5 },
      'gpt-5-mini': { input_cost_per_token: 2.5e-7, output_cost_per_token: 2e-6 },
      'claude-sonnet-4-6': { input_cost_per_token: 3e-6, output_cost_per_token: 1.5e-5 },
      'claude-sonnet-4-6-20260101': { input_cost_per_token: 3e-6, output_cost_per_token: 1.5e-5 },
    })
    expect(costsOrThrow(m, 'gpt-5').inputCostPerToken).toBe(1e-5)
    // The prefix scan must not collapse the mini onto the base model.
    expect(costsOrThrow(m, 'gpt-5-mini').inputCostPerToken).toBe(2.5e-7)
    expect(costsOrThrow(m, 'claude-sonnet-4-6').outputCostPerToken).toBe(1.5e-5)
    // A dated pin strips to the bare model.
    expect(costsOrThrow(m, 'claude-sonnet-4-6-20260101').outputCostPerToken).toBe(1.5e-5)
  })

  it('a genuine vendor-prefixed key is NOT peeled onto the vendor own card', async () => {
    // The peeled candidates run last, so a rehost's own row for the id as written outranks the bare vendor name.
    const m = await pricedBy({
      'vertex_ai/xai/seam-grok': { input_cost_per_token: 2.75e-6, output_cost_per_token: 7e-6 },
      'xai/seam-grok': { input_cost_per_token: 2e-6, output_cost_per_token: 6e-6 },
      'seam-grok': { input_cost_per_token: 9e-6, output_cost_per_token: 9e-6 },
    })
    expect(costsOrThrow(m, 'vertex_ai/xai/seam-grok').inputCostPerToken).toBe(2.75e-6)
    expect(costsOrThrow(m, 'xai/seam-grok').inputCostPerToken).toBe(2e-6)
    // Without its own card, the two-hop id falls through to the bare name, not to the single-hop `xai/` card.
    expect(costsOrThrow(m, 'vertex_ai/extra/seam-grok').inputCostPerToken).toBe(9e-6)
  })

  it('an unknown segment stops the peeling, so nothing invents a price', async () => {
    // `notarouter/` is not a known segment. Peeling is bounded by the known set, or a call no row covers would get a
    // price.
    const m = await pricedBy({ 'seam-unknown-hop': BASE })
    expect(m.getModelCosts('notarouter/extra/seam-unknown-hop')).toBeNull()
    // Stripping exactly one unknown segment is `getCanonicalName` behaviour.
    expect(rates(costsOrThrow(m, 'notarouter/seam-unknown-hop'))).toEqual(rates(costsOrThrow(m, 'seam-unknown-hop')))
  })

  it('an exact Price override still outranks a routing candidate', async () => {
    const m = await pricedBy({ 'seam-override-order': BASE })
    m.setPriceOverrides({ 'seam-override-order': { input: 7, output: 21 } })
    expect(costsOrThrow(m, 'openrouter/anthropic/seam-override-order').inputCostPerToken).toBe(7e-6)
    m.setPriceOverrides({})
  })

  it('a routed id is bit-identical to its bare form when neither has a tier rule', async () => {
    // Asserted as a cost, so a divergence in any rate field shows.
    const m = await pricedBy({ 'seam-identical': { ...BASE, cache_read_input_token_cost: 5e-8 } })
    for (const prompt of [0, 1_000, 500_000]) {
      const bare = m.calculateCost('seam-identical', prompt, 100, 0, 0, 0)
      for (const routed of [
        'openrouter/anthropic/seam-identical',
        'accounts/fireworks/models/seam-identical',
        'bedrock/seam-identical',
      ]) {
        expect(m.calculateCost(routed, prompt, 100, 0, 0, 0)).toBe(bare)
      }
    }
  })
})

describe('a direct upstream row wins over a stripped alias derived from any other row', () => {
  // Upstream's key order is arbitrary, so a rehoster's row can precede the vendor's own. Both orders must resolve the
  // same.
  function payload(rehosterFirst: boolean): Record<string, unknown> {
    const rehoster = {
      'azure_ai/seam-opus': { input_cost_per_token: 9e-6, output_cost_per_token: 9e-6 },
    }
    const direct = {
      'seam-opus': {
        input_cost_per_token: 5e-6,
        output_cost_per_token: 25e-6,
        provider_specific_entry: { fast: 2 },
      },
    }
    return rehosterFirst ? { ...rehoster, ...direct } : { ...direct, ...rehoster }
  }

  it('the direct row wins when the rehoster is written first', async () => {
    const m = await pricedBy(payload(true))
    const costs = costsOrThrow(m, 'seam-opus')
    expect(costs.inputCostPerToken).toBe(5e-6)
    expect(costs.outputCostPerToken).toBe(25e-6)
  })

  it('the direct row wins when the direct row is written first', async () => {
    const m = await pricedBy(payload(false))
    const costs = costsOrThrow(m, 'seam-opus')
    expect(costs.inputCostPerToken).toBe(5e-6)
    expect(costs.outputCostPerToken).toBe(25e-6)
  })

  it('the direct row fast multiplier survives, so fast mode is no longer dead', async () => {
    // `provider_specific_entry.fast` is only on the direct row, so a lost direct row shows as fast mode priced at 1x.
    for (const rehosterFirst of [true, false]) {
      const m = await pricedBy(payload(rehosterFirst))
      const standard = m.calculateCost('seam-opus', 1_000, 100, 0, 0, 0, 'standard')
      const fast = m.calculateCost('seam-opus', 1_000, 100, 0, 0, 0, 'fast')
      expect(fast).toBeCloseTo(standard * 2, 12)
    }
  })

  it('a rehoster [0,0] stub cannot claim a name the vendor prices', async () => {
    // The shape of gemini-exp-1206: the prefixed row is a $0 stub and the bare row the real $0.30/M / $2.50/M card.
    const m = await pricedBy({
      'gemini/seam-exp': { input_cost_per_token: 0, output_cost_per_token: 0 },
      'seam-exp': { input_cost_per_token: 3e-7, output_cost_per_token: 2.5e-6 },
    })
    const costs = costsOrThrow(m, 'seam-exp')
    expect(costs.inputCostPerToken).toBe(3e-7)
    expect(costs.outputCostPerToken).toBe(2.5e-6)
    expect(m.calculateCost('seam-exp', 1_000_000, 1_000_000, 0, 0, 0)).toBeGreaterThan(0)
  })

  it('the rehoster own prefixed key still resolves to ITS card', async () => {
    // A session that ran on the rehost must price at the rate it was charged.
    const m = await pricedBy(payload(true))
    expect(costsOrThrow(m, 'azure_ai/seam-opus').inputCostPerToken).toBe(9e-6)
  })

  it('the derived case-insensitive index inherits the same precedence', async () => {
    // The lowercase index must be built after precedence, or a case-mismatched query reaches a rehoster's row.
    const m = await pricedBy(payload(true))
    expect(costsOrThrow(m, 'SEAM-OPUS').inputCostPerToken).toBe(5e-6)
  })
})

describe('an honest $0 cache rate does not make a model look unpriced', () => {
  it('a free-to-cache model is not reported by findUnpricedModels', async () => {
    const m = await pricedBy({
      'seam-free-cache': {
        input_cost_per_token: 2.5e-6,
        output_cost_per_token: 1e-5,
        cache_read_input_token_cost: 1.25e-6,
      },
    })
    expect(costsOrThrow(m, 'seam-free-cache').cacheWriteCostPerToken).toBe(0)
    const unpriced = m.findUnpricedModels([{ model: 'seam-free-cache', calls: 12, cost: 0, tokens: 40_000 }])
    expect(unpriced).toEqual([])
  })

  it('a model that bills cache traffic alone is still recognised as priced', async () => {
    // Only the cache rate is positive, which still bills money, so this is not a zero-priced stub.
    const m = await pricedBy({
      'seam-cache-only': { input_cost_per_token: 0, output_cost_per_token: 0, cache_read_input_token_cost: 1e-7 },
    })
    const unpriced = m.findUnpricedModels([{ model: 'seam-cache-only', calls: 3, cost: 0, tokens: 9_000 }])
    expect(unpriced).toEqual([])
  })

  it('a genuine [0,0] stub with no billable rate is still reported as unpriced', async () => {
    // An all-zero row is still unpriced, which is the signal that invites a quick-add.
    const m = await pricedBy({ 'seam-stub': { input_cost_per_token: 0, output_cost_per_token: 0 } })
    const unpriced = m.findUnpricedModels([{ model: 'seam-stub', calls: 5, cost: 0, tokens: 2_000 }])
    expect(unpriced.map(r => r.model)).toEqual(['seam-stub'])
  })

  it('an unknown model still prices to exactly 0', async () => {
    const m = await pricedBy({})
    expect(m.calculateCost('seam-never-heard-of-it', 1_000_000, 1_000_000, 0, 0, 0)).toBe(0)
    expect(m.getModelCosts('seam-never-heard-of-it')).toBeNull()
  })
})

describe('the Models view reports the output the scan billed', () => {
  // A `codex` rollout's `output_tokens` already contains `reasoning_tokens`, so adding them would show more output than
  // was billed.
  function runtimeWith(provider: string, output: number, reasoning: number, model: string): TestRuntime {
    const { runtime } = openLedgerFixture()
    const iso = new Date('2026-07-10T12:00:00').toISOString()
    const base = buildFixtureCachedCall(0)
    const call = {
      ...base,
      provider,
      model,
      usage: {
        ...base.usage,
        inputTokens: 1_000,
        outputTokens: output,
        reasoningTokens: reasoning,
        cacheCreationInputTokens: 0,
        cacheReadInputTokens: 0,
        cachedInputTokens: 0,
        webSearchRequests: 0,
      },
      costUSD: 0,
      timestamp: iso,
    }
    portModelsCall(runtime, provider, call)
    return runtime
  }

  // OpenAI contract: reasoning is a subset of the reported output.
  const CODEX = { provider: 'codex', output: 30, reasoning: 10, model: 'gpt-5' }
  // Gemini reports reasoning as a separate counter.
  const GEMINI = { provider: 'gemini', output: 100, reasoning: 40, model: 'gemini-3.1-pro-preview' }

  it('a codex by-model bucket reports the reported output, not output + reasoning', () => {
    const runtime = runtimeWith(CODEX.provider, CODEX.output, CODEX.reasoning, CODEX.model)
    const payload = modelsView(runtime)
    const row = payload.byModel[0]!
    // 30, not 40: the scan billed 30.
    expect(row.outputTokens).toBe(30)
    // The raw reasoning count stays in the audit row.
    expect(payload.audit[0]!.raw.reasoningTokens).toBe(10)
  })

  it('a codex by-task bucket reports the same count as its by-model sibling', () => {
    const runtime = runtimeWith(CODEX.provider, CODEX.output, CODEX.reasoning, CODEX.model)
    const payload = modelsView(runtime)
    expect(payload.byTask[0]!.outputTokens).toBe(payload.byModel[0]!.outputTokens)
  })

  it("a codex audit row's displayed output matches what the scan billed", () => {
    const runtime = runtimeWith(CODEX.provider, CODEX.output, CODEX.reasoning, CODEX.model)
    const payload = modelsView(runtime)
    const audit = payload.audit[0]!
    expect(audit.displayed.outputTokens).toBe(30)
    // The cost block uses the same number, so the two cannot disagree.
    const rates = audit.rates!
    expect(audit.cost.output).toBeCloseTo(30 * rates.outputCostPerToken, 12)
    // The view must report what the engine bills for that call.
    expect(audit.cost.recomputedTotalUSD).toBeCloseTo(calculateCost(CODEX.model, 1_000, 30, 0, 0, 0), 12)
  })

  it('a provider outside the set still gets the fold, in all three places', () => {
    const runtime = runtimeWith(GEMINI.provider, GEMINI.output, GEMINI.reasoning, GEMINI.model)
    const payload = modelsView(runtime)
    // Thoughts are a separate counter here, so the whole bill is 100 + 40.
    expect(payload.byModel[0]!.outputTokens).toBe(140)
    expect(payload.byTask[0]!.outputTokens).toBe(140)
    expect(payload.audit[0]!.displayed.outputTokens).toBe(140)
  })

  it('a codex row repriced through an Alias bills the same output the scan billed', () => {
    // With an Alias the lens re-prices through `calculateCost` instead of trusting the scan's cost, so it must pass the
    // billable output, not the raw one.
    const runtime = runtimeWith(CODEX.provider, CODEX.output, CODEX.reasoning, CODEX.model)
    const config: ModelsConfig = {
      aliases: [{ model: CODEX.model, aliasOf: 'gpt-5.1' }],
      overrides: [],
    }
    setModelsConfig(runtime, config)
    const payload = modelsView(runtime)
    const row = payload.byModel[0]!
    expect(row.model).toBe('gpt-5.1')
    expect(row.outputTokens).toBe(30)
    // 1000 in and 30 out at gpt-5.1's rates, never 40.
    expect(row.costUSD).toBeCloseTo(calculateCost('gpt-5.1', 1_000, 30, 0, 0, 0), 12)
    expect(row.costUSD).not.toBeCloseTo(calculateCost('gpt-5.1', 1_000, 40, 0, 0, 0), 12)
  })

  it('a codex row repriced through a Price override uses the same output count', () => {
    const runtime = runtimeWith(CODEX.provider, CODEX.output, CODEX.reasoning, CODEX.model)
    const config: ModelsConfig = {
      aliases: [],
      overrides: [{ model: CODEX.model, inputPricePerMillion: 3, outputPricePerMillion: 15 }],
    }
    setModelsConfig(runtime, config)
    const payload = modelsView(runtime)
    const row = payload.byModel[0]!
    expect(row.costUSD).toBeCloseTo(0.003 + 30 * 15e-6, 12)
    expect(row.outputTokens).toBe(30)
  })
})

describe('the Models audit lens does not badge a correctly-priced tiered row', () => {
  // The lens recomputes a cost as rates × tokens and badges any residual as "est", so it must resolve tiered rates like
  // the engine. The Alias forces a re-price, so the attributed cost comes from `calculateCost` and not from this
  // fixture.
  const XAI = 'xai/grok-4.6'
  const TIERED_PROMPT = 250_000
  // Gives the lens a second model without a tier.
  const PAYLOAD: Record<string, unknown> = {
    [XAI]: { input_cost_per_token: 2e-6, output_cost_per_token: 6e-6, cache_read_input_token_cost: 5e-7 },
  }

  interface RowOptions {
    rawModel: string
    aliasOf?: string
    inputTokens: number
    outputTokens?: number
    speed?: 'standard' | 'fast'
  }

  function auditRowFor(opts: RowOptions) {
    const { runtime } = openLedgerFixture()
    const iso = new Date('2026-07-10T12:00:00').toISOString()
    const base = buildFixtureCachedCall(0)
    const call = {
      ...base,
      // `xai` folds reasoning into output, so 0 keeps this row about the tier only.
      provider: 'xai',
      model: opts.rawModel,
      usage: {
        ...base.usage,
        inputTokens: opts.inputTokens,
        outputTokens: opts.outputTokens ?? 0,
        reasoningTokens: 0,
        cacheCreationInputTokens: 0,
        cacheReadInputTokens: 0,
        cachedInputTokens: 0,
        webSearchRequests: 0,
      },
      // Not what the row is attributed: the Alias makes the lens re-price it.
      costUSD: 0,
      speed: opts.speed ?? 'standard',
      timestamp: iso,
    }
    portModelsCall(runtime, 'xai', call)
    const config: ModelsConfig = {
      aliases: opts.aliasOf ? [{ model: opts.rawModel, aliasOf: opts.aliasOf }] : [],
      overrides: [],
    }
    setModelsConfig(runtime, config)
    const payload = modelsView(runtime)
    return payload.audit[0]!
  }

  it('a tiered row recomputes to the same total the engine billed', async () => {
    await pricedBy(PAYLOAD)
    const audit = auditRowFor({ rawModel: 'seam-grok-alias', aliasOf: XAI, inputTokens: TIERED_PROMPT })
    // Tiered: 250,000 × $4/M = $1.00.
    expect(audit.attributedCostUSD).toBeCloseTo(1, 9)
    // The lens and `calculateCost` share the `getTieredModelCosts` resolver.
    expect(audit.cost.recomputedTotalUSD).toBeCloseTo(1, 9)
    // So the badge does not fire.
    expect(isAuditEstimated(audit)).toBe(false)
    expect(audit.rates!.inputCostPerToken).toBe(4e-6)
  })

  it('a NON-tiered row still badges, on the cause the badge is for', async () => {
    // A fast-mode call bills `fastMultiplier`, which a flat recompute cannot express, so the badge must still fire.
    // Uses an untiered model and a residual in dollars, well above the half-cent threshold.
    await pricedBy({
      ...PAYLOAD,
      'seam-fast-model': {
        input_cost_per_token: 1e-6,
        output_cost_per_token: 2e-6,
        provider_specific_entry: { fast: 4 },
      },
    })
    const audit = auditRowFor({
      rawModel: 'seam-fast-alias',
      aliasOf: 'seam-fast-model',
      inputTokens: 1_000_000,
      speed: 'fast',
    })
    // 1M × $1/M × 4 = $4.00 attributed, $1.00 recomputed.
    expect(audit.attributedCostUSD).toBeCloseTo(4, 9)
    expect(audit.cost.recomputedTotalUSD).toBeCloseTo(1, 9)
    expect(isAuditEstimated(audit)).toBe(true)
  })

  it('a re-hoster row keeps its own flat card and its own badge verdict', async () => {
    // `us.xai.grok-4.6` publishes no above-200k terms, so it is exactly priced at the flat rate.
    await pricedBy({
      ...PAYLOAD,
      'us.xai.grok-4.6': {
        input_cost_per_token: 2.2e-6,
        output_cost_per_token: 6.6e-6,
        cache_read_input_token_cost: 5.5e-7,
      },
    })
    const audit = auditRowFor({ rawModel: 'seam-grok-alias', aliasOf: 'us.xai.grok-4.6', inputTokens: TIERED_PROMPT })
    expect(audit.attributedCostUSD).toBeCloseTo(250_000 * 2.2e-6, 9)
    expect(audit.cost.recomputedTotalUSD).toBeCloseTo(250_000 * 2.2e-6, 9)
    expect(audit.rates!.inputCostPerToken).toBe(2.2e-6)
    expect(isAuditEstimated(audit)).toBe(false)
  })

  it('a tiered re-hoster row is badged for no second reason', async () => {
    // `azure_ai/grok-4.6` has its own tier row, so the lens must reach the premium card through the same resolver.
    await pricedBy({
      ...PAYLOAD,
      'azure_ai/grok-4.6': {
        input_cost_per_token: 1.25e-6,
        output_cost_per_token: 6e-6,
        cache_read_input_token_cost: 5e-7,
      },
    })
    const audit = auditRowFor({ rawModel: 'seam-grok-alias', aliasOf: 'azure_ai/grok-4.6', inputTokens: TIERED_PROMPT })
    expect(audit.attributedCostUSD).toBeCloseTo(250_000 * 4e-6, 9)
    expect(audit.cost.recomputedTotalUSD).toBeCloseTo(250_000 * 4e-6, 9)
    expect(audit.rates!.inputCostPerToken).toBe(4e-6)
    expect(isAuditEstimated(audit)).toBe(false)
  })
})

// MUST STAY LAST IN THIS FILE: `vi.resetModules()` cannot be undone, and earlier cases need `pricedBy` to write to the
// module instance the static imports read.
describe('a user price override beats a tier in every form getModelCosts honours', () => {
  // Prefix and case-insensitive overrides sit below the catalog lookups, so only an empty catalog reaches them. The
  // tier rule lives in the module and still applies.
  const TIERED_PROMPT = 250_000
  const TIERED_TOTAL = 250_000 * 4e-6
  const OVERRIDE_TOTAL = 250_000 * 3e-6

  /** With an empty snapshot no catalog row answers before the tier rule. */
  async function engineWithoutSnapshot(): Promise<typeof Models> {
    vi.resetModules()
    vi.doMock(SNAPSHOT_MODULE, () => ({ default: {} }))
    const fresh = await import('@watchtower/infrastructure/pricing/models')
    freshCacheDir()
    await Effect.runPromise(
      fresh
        .refreshPricingNowEffect()
        .pipe(
          Effect.provide(HttpFetch.layerWithFetch(fakeFetchOk({}))),
          Effect.provide(appConfigWithValues({ vercelGatewayApiKey: null, pricingCacheTtlMs: Infinity })),
          Effect.provide(NodeFileSystem.layer),
        ),
    )
    return fresh
  }

  afterEach(() => {
    vi.doUnmock(SNAPSHOT_MODULE)
  })

  it('control: with no catalog row and no override, the rule still prices nothing', async () => {
    const m = await engineWithoutSnapshot()
    expect(m.getModelCosts('xai/grok-4.6')).toBeNull()
    // A tier is a premium on a card, never a card: unknown stays exactly 0.
    expect(m.calculateCost('xai/grok-4.6', TIERED_PROMPT, 0, 0, 0, 0)).toBe(0)
  })

  it('the EXACT override form is honoured', async () => {
    const m = await engineWithoutSnapshot()
    m.setPriceOverrides({ 'xai/grok-4.6': { input: 3, output: 9 } })
    expect(m.calculateCost('xai/grok-4.6', TIERED_PROMPT, 0, 0, 0, 0)).toBeCloseTo(OVERRIDE_TOTAL, 12)
    expect(m.calculateCost('xai/grok-4.6', TIERED_PROMPT, 0, 0, 0, 0)).not.toBeCloseTo(TIERED_TOTAL, 12)
  })

  it('the PREFIX override form is honoured', async () => {
    // `grok` is a prefix of the canonical name, so `getPriceOverridePrefix` answers any `grok-…` id.
    const m = await engineWithoutSnapshot()
    m.setPriceOverrides({ grok: { input: 3, output: 9 } })
    // A model the exact form could never match proves the prefix lookup answers.
    expect(m.getModelCosts('grok-4.7')!.inputCostPerToken).toBe(3e-6)
    expect(m.calculateCost('xai/grok-4.6', TIERED_PROMPT, 0, 0, 0, 0)).toBeCloseTo(OVERRIDE_TOTAL, 12)
    expect(m.calculateCost('xai/grok-4.6', TIERED_PROMPT, 0, 0, 0, 0)).not.toBeCloseTo(TIERED_TOTAL, 12)
  })

  it('the CASE-INSENSITIVE override form is honoured', async () => {
    const m = await engineWithoutSnapshot()
    m.setPriceOverrides({ 'XAI/GROK-4.6': { input: 3, output: 9 } })
    expect(m.calculateCost('xai/grok-4.6', TIERED_PROMPT, 0, 0, 0, 0)).toBeCloseTo(OVERRIDE_TOTAL, 12)
    expect(m.calculateCost('xai/grok-4.6', TIERED_PROMPT, 0, 0, 0, 0)).not.toBeCloseTo(TIERED_TOTAL, 12)
  })

  it('with no override in any form, the tier still applies', async () => {
    // Yielding to overrides must not switch the tier off.
    const m = await engineWithoutSnapshot()
    m.setPriceOverrides({ 'xai/other-model': { input: 3, output: 9 } })
    expect(m.calculateCost('xai/grok-4.6', TIERED_PROMPT, 0, 0, 0, 0)).toBe(0)
  })
})

// Runs the real script as a child process against temp files.
describe('pricing:bundle --check survives a CRLF checkout', () => {
  const UPSTREAM: Record<string, unknown> = {
    sample_spec: { input_cost_per_token: 0, output_cost_per_token: 0 },
    'xai/seam-model': { input_cost_per_token: 2e-6, output_cost_per_token: 6e-6, cache_read_input_token_cost: 5e-7 },
    // A rehoster row, so the bundle holds a stripped alias too.
    'azure_ai/seam-model': { input_cost_per_token: 1.25e-6, output_cost_per_token: 6e-6 },
  }

  function runBundler(args: string[]): number {
    try {
      execFileSync(process.execPath, [BUNDLER, ...args], { stdio: 'pipe' })
      return 0
    } catch (error) {
      return typeof (error as { status?: number }).status === 'number' ? (error as { status: number }).status : 1
    }
  }

  /** CRLF is what a Windows clone with `core.autocrlf=true` hands the script. */
  function generateBundle(): { lf: string; crlf: string; dir: string } {
    const dir = mkdtempSync(join(tmpdir(), 'tr-bundle-check-'))
    const upstreamPath = join(dir, 'upstream.json')
    const lfPath = join(dir, 'bundle-lf.json')
    writeFileSync(upstreamPath, JSON.stringify(UPSTREAM), 'utf-8')
    expect(runBundler(['--input', upstreamPath, '--snapshot', lfPath])).toBe(0)
    const lf = readFileSync(lfPath, 'utf-8')
    return { lf, crlf: lf.replace(/\n/g, '\r\n'), dir }
  }

  it('passes against an LF bundle', () => {
    const { lf, crlf, dir } = generateBundle()
    const lfPath = join(dir, 'check-lf.json')
    const crlfPath = join(dir, 'check-crlf.json')
    writeFileSync(lfPath, lf, 'utf-8')
    writeFileSync(crlfPath, crlf, 'utf-8')
    expect(runBundler(['--check', '--input', join(dir, 'upstream.json'), '--snapshot', lfPath])).toBe(0)
  })

  it('passes against a CRLF bundle, which is what a Windows clone checks out', () => {
    // The generator writes LF, so the comparison must ignore line endings.
    const { crlf, dir } = generateBundle()
    const crlfPath = join(dir, 'check-crlf.json')
    writeFileSync(crlfPath, crlf, 'utf-8')
    expect(crlf).toContain('\r\n')
    expect(runBundler(['--check', '--input', join(dir, 'upstream.json'), '--snapshot', crlfPath])).toBe(0)
  })

  it('still fails on a real difference, so the normalization papers over nothing', () => {
    // Changed content must still report drift with either line ending.
    const { lf, crlf, dir } = generateBundle()
    const upstreamPath = join(dir, 'upstream.json')
    const moved = { ...UPSTREAM, 'xai/seam-model': { input_cost_per_token: 3e-6, output_cost_per_token: 6e-6 } }
    const movedUpstream = join(dir, 'upstream-moved.json')
    writeFileSync(movedUpstream, JSON.stringify(moved), 'utf-8')
    const lfPath = join(dir, 'moved-lf.json')
    const crlfPath = join(dir, 'moved-crlf.json')
    writeFileSync(lfPath, lf, 'utf-8')
    writeFileSync(crlfPath, crlf, 'utf-8')
    expect(runBundler(['--check', '--input', movedUpstream, '--snapshot', lfPath])).toBe(1)
    expect(runBundler(['--check', '--input', movedUpstream, '--snapshot', crlfPath])).toBe(1)
    // Unchanged upstream passes, so the failures above come from the rate and not the fixture.
    expect(runBundler(['--check', '--input', upstreamPath, '--snapshot', crlfPath])).toBe(0)
  })
})
