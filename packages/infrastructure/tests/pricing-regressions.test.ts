import { billableOutputTokens } from '@watchtower/core/ingestion/normalization/billable-output'
import { describe, expect, it } from 'vitest'

import { calculateCost, getModelCosts } from '../src/pricing/models.js'

describe('pricing regressions (ADR 0033)', () => {
  it('prices a fast-mode call at the published multiplier, not a stale one', () => {
    // The vendor publishes no fast-mode premium for these two.
    for (const model of ['claude-opus-4-6', 'claude-opus-4-7']) {
      expect(getModelCosts(model)?.fastMultiplier).toBe(1)
      expect(calculateCost(model, 0, 1_000_000, 0, 0, 0, 'fast')).toBeCloseTo(25, 6)
      expect(calculateCost(model, 0, 1_000_000, 0, 0, 0, 'standard')).toBeCloseTo(25, 6)
    }
    expect(getModelCosts('claude-opus-5')?.fastMultiplier).toBe(2)
    expect(calculateCost('claude-opus-5', 0, 1_000_000, 0, 0, 0, 'fast')).toBeCloseTo(50, 6)
  })

  it('reads a cache rate the vendor publishes instead of a sibling’s', () => {
    // This model discounts cache reads to 2.5% of input, not 10%. Without its own row the lookup prefix-matches
    // `claude-fable-5` and bills them 4x high.
    const fable = getModelCosts('claude-fable-5-1')!
    expect(fable.inputCostPerToken).toBeCloseTo(10e-6, 12)
    expect(fable.cacheReadCostPerToken).toBeCloseTo(0.25e-6, 12)
    expect(getModelCosts('claude-fable-5')!.cacheReadCostPerToken).toBeCloseTo(1e-6, 12)
  })

  it('bills reasoning once for a provider that reports it inside output', () => {
    // OpenAI reports reasoning_tokens as a subset of output_tokens; a provider that reports them disjointly gets the
    // sum.
    expect(billableOutputTokens('claude', 30, 10)).toBe(30)
    expect(billableOutputTokens('codex', 30, 10)).toBe(30)
    expect(billableOutputTokens('copilot', 30, 10)).toBe(30)
    expect(billableOutputTokens('gemini', 30, 10)).toBe(40)
    expect(billableOutputTokens('qwen', 30, 10)).toBe(40)
  })

  it('reads an omitted cache-write rate as free, not as a premium', () => {
    // The 1.25x of input is Anthropic's 5-minute cache-write ratio; OpenAI charges no cache-write premium.
    const gpt4o = getModelCosts('gpt-4o')!
    expect(gpt4o.cacheWriteCostPerToken).toBe(0)
    expect(gpt4o.cacheReadCostPerToken).toBeCloseTo(1.25e-6, 12)
    expect(getModelCosts('claude-sonnet-4-6')!.cacheWriteCostPerToken).toBeCloseTo(3.75e-6, 12)
  })

  it('prices a first-party model id at the first-party rate, not a re-hoster’s', () => {
    // Upstream has no bare `claude-3-5-haiku` key. `vertex_ai/claude-3-5-haiku` strips onto it at $1.00/$5.00, while
    // first-party spellings say $0.80/$4.00.
    const bare = getModelCosts('claude-3-5-haiku')!
    const firstParty = getModelCosts('anthropic.claude-3-5-haiku-20241022-v1:0')!
    expect(bare.inputCostPerToken).toBe(firstParty.inputCostPerToken)
    expect(bare.outputCostPerToken).toBe(firstParty.outputCostPerToken)
    expect(getModelCosts('vertex_ai/claude-3-5-haiku')!.inputCostPerToken).toBeCloseTo(1e-6, 12)
  })

  it('keeps retired models that the built-in aliases point at priced', () => {
    // Without these rows a retired Claude model resolves to a re-hoster's same-named model at a third of the price,
    // and the Kimi K2 family behind `kimi-auto` goes unpriced.
    const opus4 = getModelCosts('claude-4-opus')!
    expect(opus4.inputCostPerToken).toBeCloseTo(15e-6, 12)
    expect(opus4.outputCostPerToken).toBeCloseTo(75e-6, 12)
    expect(getModelCosts('kimi-auto')!.inputCostPerToken).toBeCloseTo(0.6e-6, 12)
    expect(getModelCosts('kimi-k2-thinking')!.outputCostPerToken).toBeCloseTo(2.5e-6, 12)
  })

  it('reproduces a known-good bill exactly, cache tiers included', () => {
    // claude-sonnet-5: $2/M in, $10/M out, $2.50/M five-minute write, $0.20/M read. One-hour cache writes (1,324,414
    // of the tokens) bill at 1.6x the five-minute rate, which is 2x input.
    const tokens = {
      model: 'claude-sonnet-5',
      input: 1534,
      output: 665208,
      cacheWrite: 1_607_100,
      oneHourWrite: 1_324_414,
      cacheRead: 150_648_563,
    }
    expect(
      calculateCost(tokens.model, tokens.input, tokens.output, tokens.cacheWrite, tokens.cacheRead, 0, 'standard', 0),
    ).toBeCloseTo(40.8026106, 7)
    expect(
      calculateCost(
        tokens.model,
        tokens.input,
        tokens.output,
        tokens.cacheWrite,
        tokens.cacheRead,
        0,
        'standard',
        tokens.oneHourWrite,
      ),
    ).toBeCloseTo(42.7892316, 7)
  })
})
