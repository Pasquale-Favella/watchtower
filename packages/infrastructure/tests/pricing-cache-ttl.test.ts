// The pricing cache must expire (ADR 0033): with an infinite default TTL, a machine first launched offline would
// keep the bundled snapshot forever.
import { mkdtempSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import * as NodeFileSystem from '@effect/platform-node/NodeFileSystem'
import * as ConfigProvider from 'effect/ConfigProvider'
import * as Effect from 'effect/Effect'
import * as Redacted from 'effect/Redacted'
import { describe, expect, it } from 'vitest'

import { DEFAULT_PRICING_CACHE_TTL_MS, resolvePricingCacheTtlMs } from '../src/config/environment.js'
import { HttpFetch } from '../src/ingestion/fetch-utils.js'
import { getModelCosts, loadPricingEffect } from '../src/pricing/models.js'
import {
  ambientAppConfig,
  type AppConfigTestValues,
  appConfigWithPaths,
  appConfigWithValues,
  readConfigValues,
} from './support/app-config.js'

const MS_PER_HOUR = 60 * 60 * 1000

function readLiveEnv(record: Record<string, string | undefined>): Promise<AppConfigTestValues> {
  return Effect.runPromise(
    readConfigValues.pipe(
      Effect.provide(ambientAppConfig),
      Effect.provideService(ConfigProvider.ConfigProvider, ConfigProvider.fromEnvRecord(record)),
    ),
  )
}

describe('resolvePricingCacheTtlMs', () => {
  it('converts a positive numeric string from hours to milliseconds', () => {
    expect(resolvePricingCacheTtlMs('2')).toBe(2 * MS_PER_HOUR)
    expect(resolvePricingCacheTtlMs('0.5')).toBe(0.5 * MS_PER_HOUR)
    expect(resolvePricingCacheTtlMs('72')).toBe(72 * MS_PER_HOUR)
  })

  it('falls back to the finite default for every value that is not a positive number', () => {
    expect(resolvePricingCacheTtlMs(undefined)).toBe(DEFAULT_PRICING_CACHE_TTL_MS)
    expect(resolvePricingCacheTtlMs('')).toBe(DEFAULT_PRICING_CACHE_TTL_MS)
    expect(resolvePricingCacheTtlMs('nope')).toBe(DEFAULT_PRICING_CACHE_TTL_MS)
    expect(resolvePricingCacheTtlMs('0')).toBe(DEFAULT_PRICING_CACHE_TTL_MS)
    expect(resolvePricingCacheTtlMs('-2')).toBe(DEFAULT_PRICING_CACHE_TTL_MS)
    expect(resolvePricingCacheTtlMs('Infinity')).toBe(DEFAULT_PRICING_CACHE_TTL_MS)
    expect(resolvePricingCacheTtlMs('NaN')).toBe(DEFAULT_PRICING_CACHE_TTL_MS)
  })

  it('regression: an unset TTL is 24 hours, not Infinity (the cache-never-expires defect)', () => {
    // With `Infinity` the loader would never reach the fetch. 24 h matches the FX rates (ADR 0009).
    expect(DEFAULT_PRICING_CACHE_TTL_MS).toBe(86_400_000)
    expect(DEFAULT_PRICING_CACHE_TTL_MS).toBe(24 * MS_PER_HOUR)
    expect(resolvePricingCacheTtlMs(undefined)).toBe(86_400_000)
    expect(Number.isFinite(DEFAULT_PRICING_CACHE_TTL_MS)).toBe(true)
  })

  it('regression: no input reaches Infinity, so expiry can never be disabled by accident', () => {
    // No spelling may opt out of expiry.
    for (const raw of [undefined, '', ' ', 'nope', '0', '-1', '-0', 'Infinity', 'NaN', 'null', '1e999']) {
      expect(Number.isFinite(resolvePricingCacheTtlMs(raw)), `${String(raw)} must not resolve to Infinity`).toBe(true)
    }
  })

  it('a large positive value is honoured rather than clamped back to the default', () => {
    // The default is not a ceiling.
    expect(resolvePricingCacheTtlMs('720')).toBe(720 * MS_PER_HOUR)
  })
})

describe('AppConfig reads WATCHTOWER_PRICING_TTL_HOURS through Config', () => {
  it('serves the finite default when the var is absent', async () => {
    await expect(readLiveEnv({})).resolves.toEqual({
      vercelGatewayApiKey: null,
      pricingCacheTtlMs: 86_400_000,
    })
  })

  it('serves the override when the var is set', async () => {
    await expect(readLiveEnv({ WATCHTOWER_PRICING_TTL_HOURS: '6' })).resolves.toEqual({
      vercelGatewayApiKey: null,
      pricingCacheTtlMs: 6 * MS_PER_HOUR,
    })
  })

  it('serves the default for a value the parser rejects, not Infinity', async () => {
    for (const raw of ['nope', '0', '-2']) {
      const env = await readLiveEnv({ WATCHTOWER_PRICING_TTL_HOURS: raw })
      expect(env.pricingCacheTtlMs, `${raw} must not become Infinity`).toBe(86_400_000)
    }
  })

  it('leaves the service shape and the gateway key untouched', async () => {
    const env = await readLiveEnv({ AI_GATEWAY_API_KEY: 'primary-key', VERCEL_OIDC_TOKEN: 'fallback-key' })
    expect(Object.keys(env).sort()).toEqual(['pricingCacheTtlMs', 'vercelGatewayApiKey'])
    expect(env.vercelGatewayApiKey === null ? null : Redacted.value(env.vercelGatewayApiKey)).toBe('primary-key')
    expect(env.pricingCacheTtlMs).toBe(86_400_000)
  })

  it('the layerWithValues fake still carries an explicit value unchanged', async () => {
    // The fake bypasses the parser, so a pinned `Infinity` stays `Infinity`.
    const env = await Effect.runPromise(
      readConfigValues.pipe(
        Effect.provide(appConfigWithValues({ vercelGatewayApiKey: null, pricingCacheTtlMs: Infinity })),
      ),
    )
    expect(env.pricingCacheTtlMs).toBe(Infinity)
  })
})

// These cases drive a real cache file with the default TTL and count network calls, so they fail if the default
// regresses.
describe('the default TTL decides whether a disk cache is still live', () => {
  function writeCache(dir: string, model: string, rate: number, ageMs: number): void {
    writeFileSync(
      join(dir, 'litellm-pricing.json'),
      JSON.stringify({
        timestamp: Date.now() - ageMs,
        data: {
          [model]: {
            inputCostPerToken: rate,
            outputCostPerToken: rate * 2,
            cacheWriteCostPerToken: 0,
            cacheReadCostPerToken: 0,
            webSearchCostPerRequest: 0.01,
            fastMultiplier: 1,
          },
        },
      }),
    )
  }

  function countingFetch(models: Record<string, { input_cost_per_token: number; output_cost_per_token: number }>) {
    const state = {
      calls: 0,
      fetch: (async () => {
        state.calls += 1
        return new Response(JSON.stringify(models), {
          status: 200,
          headers: { 'content-type': 'application/json' },
        })
      }) as unknown as typeof fetch,
    }
    return state
  }

  /** A live `AppConfig` layer, so the TTL is whatever the parser makes of the env record. */
  async function loadFromDisk(fetchImpl: typeof fetch, cacheDir: string): Promise<void> {
    await Effect.runPromise(
      loadPricingEffect()
        .pipe(Effect.provide(NodeFileSystem.layer))
        .pipe(
          Effect.provide(HttpFetch.layerWithFetch(fetchImpl)),
          Effect.provide(appConfigWithPaths({ cacheDir })),
          // No TTL variable, so the default applies.
          Effect.provideService(ConfigProvider.ConfigProvider, ConfigProvider.fromEnvRecord({})),
        ),
    )
  }

  it('accepts a cache written inside the default window without going to the network', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'tr-pricing-ttl-'))
    writeCache(dir, 'ttl-live-model', 1e-6, 60 * 60 * 1000)
    const upstream = countingFetch({
      'ttl-refetched-model': { input_cost_per_token: 1e-6, output_cost_per_token: 2e-6 },
    })
    await loadFromDisk(upstream.fetch, dir)
    expect(upstream.calls).toBe(0)
    expect(getModelCosts('ttl-live-model')!.inputCostPerToken).toBe(1e-6)
  })

  it('refetches a cache older than the default, and the fetched prices win', async () => {
    // One second past the default window.
    const dir = mkdtempSync(join(tmpdir(), 'tr-pricing-ttl-'))
    writeCache(dir, 'ttl-stale-model', 1e-6, DEFAULT_PRICING_CACHE_TTL_MS + 1_000)
    const upstream = countingFetch({
      'ttl-refetched-model': { input_cost_per_token: 5e-6, output_cost_per_token: 9e-6 },
    })
    await loadFromDisk(upstream.fetch, dir)
    expect(upstream.calls).toBe(1)
    expect(getModelCosts('ttl-refetched-model')!.inputCostPerToken).toBe(5e-6)
    // The fetch replaces the cache; it does not merge into it.
    expect(getModelCosts('ttl-stale-model')).toBeNull()
  })
})
