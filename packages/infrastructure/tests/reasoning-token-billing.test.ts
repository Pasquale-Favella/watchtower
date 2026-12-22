import { mkdtempSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import {
  billableOutputTokens,
  OUTPUT_INCLUSIVE_REASONING_PROVIDERS,
} from '@watchtower/core/ingestion/normalization/billable-output'
import { describe, expect, it } from 'vitest'

import { cachedTurnToClassified } from '../src/ingestion/parser.js'
import { calculateCost, captureScanPricing } from '../src/pricing/models.js'
import { codex } from '../src/provider-adapters/codex.js'
import { buildFixtureCachedCall } from './fixtures/cached-file.js'
import { providerParserIterator } from './fixtures/provider-effects.js'
import { appConfigWithPaths } from './support/app-config.js'

// Anthropic and OpenAI report reasoning as a breakdown of the output count, so adding it would bill twice.
// Gemini-shaped providers (`thoughtsTokenCount`, Hermes) report a separate counter that must be added.

describe('billableOutputTokens', () => {
  it('returns output alone for a provider whose output already includes reasoning', () => {
    expect(billableOutputTokens('claude', 500, 200)).toBe(500)
    expect(billableOutputTokens('codex', 246098, 115614)).toBe(246098)
    expect(billableOutputTokens('copilot', 300, 120)).toBe(300)
  })

  it('returns the sum for a provider whose reasoning sits outside its output', () => {
    expect(billableOutputTokens('gemini', 100, 40)).toBe(140)
    expect(billableOutputTokens('hermes', 100, 40)).toBe(140)
    expect(billableOutputTokens('opencode', 100, 40)).toBe(140)
  })

  it('treats an unknown provider as output-exclusive, so no reported reasoning is dropped', () => {
    // An unlisted provider must not silently lose its reasoning tokens from the bill.
    expect(billableOutputTokens('a-provider-that-does-not-exist-yet', 100, 40)).toBe(140)
  })

  it('is total over the non-finite and negative counts calculateCost already clamps', () => {
    // calculateCost's per-operand clamp is the single place where bad counts price to 0 (ADR 0010).
    expect(billableOutputTokens('claude', -5, -5)).toBe(-5)
    expect(billableOutputTokens('gemini', Number.NaN, 1)).toBeNaN()
    expect(billableOutputTokens('gemini', 10, Number.POSITIVE_INFINITY)).toBe(Number.POSITIVE_INFINITY)
    expect(calculateCost('gpt-5', 100, billableOutputTokens('gemini', -5, Number.NaN), 0, 0, 0)).toBeGreaterThanOrEqual(
      0,
    )
  })
})

describe('OUTPUT_INCLUSIVE_REASONING_PROVIDERS', () => {
  it('refuses runtime mutation so a later change cannot reprice history in place', () => {
    // `Object.freeze` does not seal a Set, because its contents live in an internal slot, so the mutators are
    // overridden.
    expect(() => (OUTPUT_INCLUSIVE_REASONING_PROVIDERS as Set<string>).add('a-new-provider')).toThrow(TypeError)
    expect(() => (OUTPUT_INCLUSIVE_REASONING_PROVIDERS as Set<string>).delete('claude')).toThrow(TypeError)
    expect(() => (OUTPUT_INCLUSIVE_REASONING_PROVIDERS as Set<string>).clear()).toThrow(TypeError)
    expect(OUTPUT_INCLUSIVE_REASONING_PROVIDERS.has('claude')).toBe(true)
  })

  it('holds exactly the providers with a documented output-inclusive contract', () => {
    expect([...OUTPUT_INCLUSIVE_REASONING_PROVIDERS].sort()).toEqual(['claude', 'codex', 'copilot'])
  })
})

describe('codex through the real parser path', () => {
  it('bills the reported output alone instead of output + reasoning', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'tr-reasoning-codex-'))
    const config = appConfigWithPaths({ cacheDir: mkdtempSync(join(tmpdir(), 'tr-reasoning-cache-')) })
    const filePath = join(dir, 'rollout-2026-07-20.jsonl')
    // OpenAI shape: 30 output tokens, 10 of which are reasoning.
    const lines = [
      {
        type: 'session_meta',
        timestamp: '2026-07-20T10:00:00.000Z',
        payload: { session_id: 'sess-reasoning', cwd: '/work/demo', model: 'gpt-5' },
      },
      {
        type: 'response_item',
        timestamp: '2026-07-20T10:00:01.000Z',
        payload: { type: 'message', role: 'user', content: [{ type: 'input_text', text: 'ship the widget' }] },
      },
      {
        type: 'event_msg',
        timestamp: '2026-07-20T10:00:02.000Z',
        payload: {
          type: 'token_count',
          info: {
            total_token_usage: {
              total_tokens: 100,
              input_tokens: 60,
              cached_input_tokens: 0,
              output_tokens: 30,
              reasoning_output_tokens: 10,
            },
            last_token_usage: {
              input_tokens: 60,
              cached_input_tokens: 0,
              output_tokens: 30,
              reasoning_output_tokens: 10,
            },
          },
        },
      },
    ]
    writeFileSync(filePath, lines.map(l => JSON.stringify(l)).join('\n'))

    const parser = codex.createSessionParser({ path: filePath, project: 'demo', provider: 'codex' }, new Set())
    const calls = []
    for await (const call of providerParserIterator(parser, config)) calls.push(call)

    expect(calls).toHaveLength(1)
    const call = calls[0]!
    expect(call.outputTokens).toBe(30)
    expect(call.reasoningTokens).toBe(10)

    // `gpt-5` output costs 1e-5 per token, so double-counting 10 tokens would add 0.0001.
    const billed = billableOutputTokens('codex', call.outputTokens, call.reasoningTokens)
    expect(billed).toBe(30)
    expect(call.costUSD).toBeCloseTo(calculateCost('gpt-5', 60, 30, 0, 0, 0), 12)
    expect(call.costUSD).not.toBeCloseTo(calculateCost('gpt-5', 60, 40, 0, 0, 0), 12)

    // The parser re-derives the cost from the cached counters here.
    const turn = {
      timestamp: '2026-07-20T10:00:02.000Z',
      sessionId: 'sess-reasoning',
      userMessage: 'ship the widget',
      calls: [
        {
          ...buildFixtureCachedCall(0),
          provider: 'codex',
          model: 'gpt-5',
          costUSD: undefined,
          usage: {
            ...buildFixtureCachedCall(0).usage,
            inputTokens: 60,
            outputTokens: 30,
            reasoningTokens: 10,
            cacheReadInputTokens: 0,
          },
        },
      ],
    }
    const classified = cachedTurnToClassified(turn, undefined, captureScanPricing())
    const roundTripped = classified.assistantCalls[0]!
    expect(roundTripped.usage.outputTokens).toBe(30)
    expect(roundTripped.usage.reasoningTokens).toBe(10)
    expect(roundTripped.costUSD).toBeCloseTo(calculateCost('gpt-5', 60, 30, 0, 0, 0), 12)
    expect(roundTripped.costUSD).not.toBeCloseTo(calculateCost('gpt-5', 60, 40, 0, 0, 0), 12)
  })
})

describe('refactor regression: a non-set provider still gets the fold', () => {
  it('keeps summing reasoning for opencode, whose counters are separate', () => {
    const turn = {
      timestamp: '2026-07-01T09:00:00.000Z',
      sessionId: 'sess-0',
      userMessage: 'Refactor the auth module',
      // opencode / demo-model, output 50 + reasoning 5.
      calls: [buildFixtureCachedCall(0)],
    }
    const classified = cachedTurnToClassified(turn, undefined, captureScanPricing())
    const call = classified.assistantCalls[0]!

    // The fixture records a costUSD, so the re-derivation is bypassed and only the fold is asserted.
    expect(billableOutputTokens('opencode', call.usage.outputTokens, call.usage.reasoningTokens)).toBe(55)
    expect(call.usage.outputTokens).toBe(50)
    expect(call.usage.reasoningTokens).toBe(5)
  })

  it('re-derives the same cost for a non-set provider whose cost was not recorded', () => {
    const base = buildFixtureCachedCall(0)
    const turn = {
      timestamp: '2026-07-01T09:00:00.000Z',
      sessionId: 'sess-0',
      userMessage: 'Refactor the auth module',
      calls: [{ ...base, costUSD: undefined }],
    }
    const call = cachedTurnToClassified(turn, undefined, captureScanPricing()).assistantCalls[0]!
    // Output 50 + reasoning 5 = 55 billed tokens.
    expect(call.costUSD).toBeCloseTo(calculateCost('demo-model', 100, 55, 0, 20, 0), 12)
  })
})
