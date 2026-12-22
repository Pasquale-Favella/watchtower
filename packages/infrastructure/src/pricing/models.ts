import { getShortModelName as getShortModelNamePure } from '@watchtower/core/domain/pricing/model-names'
import {
  calculateCostResult,
  calculateRepricedCostResult,
  capturePricingCatalogue,
  findUnpricedModels as findUnpricedModelsPure,
  getLocalSavingsBaseline as getLocalSavingsBaselinePure,
  getModelCosts as getModelCostsPure,
  getTieredModelCosts as getTieredModelCostsPure,
  isExpectedFreeModel as isExpectedFreeModelPure,
  type LocalModelSavings,
  type ModelCosts,
  type PricingCatalogue,
  type PricingConfigLookup,
  type RepricedCall,
  type UnpricedModelUsage,
} from '@watchtower/core/domain/pricing/pricing-calculation'
import { createScanPricing, type ScanPricing } from '@watchtower/core/domain/pricing/scan-pricing'
import {
  isProxiedPath as isProxiedPathPure,
  normalizeProxyPath as normalizeProxyPathPure,
  type ProxyPathConfig,
} from '@watchtower/core/domain/sessions/proxy-paths'
import * as Clock from 'effect/Clock'
import * as Effect from 'effect/Effect'
import * as FileSystem from 'effect/FileSystem'
import * as Option from 'effect/Option'
import * as Schema from 'effect/Schema'
import { join } from 'path'

import { AppConfig, configuredCacheDir } from '../config/app-config.js'
import type { AppPaths } from '../config/environment.js'
import { writeFileAtomic } from '../filesystem/atomic-write.js'
import { DEFAULT_FETCH_TIMEOUT_MS, fetchJsonWithRetry, HttpFetch } from '../ingestion/fetch-utils.js'
import snapshotData from './data/litellm-snapshot.json'
import fallbackData from './data/pricing-fallback.json'
import { warnAboutUnknownModel } from './pricing-diagnostics.js'

const decodePricingData = Schema.decodeUnknownEffect(Schema.Record(Schema.String, Schema.Unknown))

export type { ModelCosts } from '@watchtower/core/domain/pricing/pricing-calculation'
export type { ConfigRatePair, PricingConfigLookup } from '@watchtower/core/domain/pricing/pricing-calculation'
export type { UnpricedModelUsage } from '@watchtower/core/domain/pricing/pricing-calculation'
export { createPricingConfigLookup, normalizeModelKey } from '@watchtower/core/domain/pricing/pricing-calculation'

export function calculateRepricedCost(
  catalogue: PricingCatalogue,
  config: PricingConfigLookup,
  call: RepricedCall,
  paths?: AppPaths,
): number {
  const result = calculateRepricedCostResult(catalogue, config, call)
  if (!result.priced) warnAboutUnknownModel(call.effectiveModel, paths)
  return result.cost
}

type PriceOverrideRates = {
  input: number
  output: number
  cacheRead?: number
  cacheCreation?: number
}

const liteLLMEntrySchema = Schema.Struct({
  input_cost_per_token: Schema.optional(Schema.Number),
  output_cost_per_token: Schema.optional(Schema.Number),
  cache_creation_input_token_cost: Schema.optional(Schema.NullOr(Schema.Number)),
  cache_read_input_token_cost: Schema.optional(Schema.NullOr(Schema.Number)),
  provider_specific_entry: Schema.optional(Schema.Struct({ fast: Schema.optional(Schema.NullOr(Schema.Number)) })),
})
const decodeLiteLLMEntry = Schema.decodeUnknownOption(liteLLMEntrySchema)

type LiteLLMEntry = Schema.Schema.Type<typeof liteLLMEntrySchema>

// [input, output, cacheWrite, cacheRead, fastMultiplier] in USD per token.
// In vendor data a null cache rate means the vendor does not charge it ($0), not a gap to guess (ADR 0010).
type SnapshotEntry = [number, number, number | null, number | null, (number | null)?]

const LITELLM_URL = 'https://raw.githubusercontent.com/BerriAI/litellm/main/model_prices_and_context_window.json'
const WEB_SEARCH_COST = 0.01

// Published USD/token prices that override the catalogue. Cursor house models: https://cursor.com/docs/models;
// Cursor publishes no cache-write rate, so the input rate is used.
// Other rows cover models LiteLLM deleted while sessions still name them: without a row the id falls through to a
// re-hoster's price.
// Retired OpenAI, Cohere, Mistral and Grok ids are left out on purpose: unpriced is better than a stale copied rate
// (ADR 0010).
const BUILTIN_PRICE_OVERRIDES: Record<string, SnapshotEntry> = {
  'composer-2.5': [0.5e-6, 2.5e-6, 0.5e-6, 0.2e-6],
  'composer-2': [0.5e-6, 2.5e-6, 0.5e-6, 0.2e-6],
  'composer-1.5': [3.5e-6, 17.5e-6, 3.5e-6, 0.35e-6],
  'composer-1': [1.25e-6, 10e-6, 1.25e-6, 0.125e-6],
  // Anthropic: 1.25x input for cache write, 0.1x for cache read.
  'claude-opus-4': [15e-6, 75e-6, 18.75e-6, 1.5e-6],
  'claude-opus-4-1': [15e-6, 75e-6, 18.75e-6, 1.5e-6],
  'claude-3-opus': [15e-6, 75e-6, 18.75e-6, 1.5e-6],
  'claude-sonnet-4': [3e-6, 15e-6, 3.75e-6, 0.3e-6],
  'claude-3-7-sonnet': [3e-6, 15e-6, 3.75e-6, 0.3e-6],
  // The catalogue holds this bare name only as a stripped Vertex alias at $1.00/$5.00. Direct API sessions pay
  // Anthropic's $0.80/$4.00 (ADR 0033).
  'claude-3-5-haiku': [0.8e-6, 4e-6, 1e-6, 0.08e-6],
  // Moonshot publishes no cache-write rate, so it is 0.
  'kimi-k2-thinking': [0.6e-6, 2.5e-6, 0, 0.15e-6],
  'kimi-k2-thinking-turbo': [1.15e-6, 8e-6, 0, 0.15e-6],
}

// Anthropic's published ratios for a 5-minute cache. Valid only for prices authored in this repo or by the user,
// never for vendor data.
const CACHE_WRITE_MULTIPLIER_FROM_INPUT = 1.25
const CACHE_READ_MULTIPLIER_FROM_INPUT = 0.1

function assembleCosts(
  input: number,
  output: number,
  cacheWrite: number,
  cacheRead: number,
  fast: number | null | undefined,
): ModelCosts {
  return {
    inputCostPerToken: input,
    outputCostPerToken: output,
    cacheWriteCostPerToken: cacheWrite,
    cacheReadCostPerToken: cacheRead,
    webSearchCostPerRequest: WEB_SEARCH_COST,
    fastMultiplier: fast ?? 1,
  }
}

// For vendor data: an absent cache rate is $0, never derived. OpenAI models have no cache-write charge, and
// deriving one would invent spend (ADR 0010).
function vendorCosts(
  input: number,
  output: number,
  cacheWrite: number | null | undefined,
  cacheRead: number | null | undefined,
  fast: number | null | undefined,
): ModelCosts {
  return assembleCosts(input, output, cacheWrite ?? 0, cacheRead ?? 0, fast)
}

// For hand-maintained rows and user overrides: an unstated cache rate is derived from the input rate.
function gapFillCosts(
  input: number,
  output: number,
  cacheWrite: number | null | undefined,
  cacheRead: number | null | undefined,
  fast: number | null | undefined,
): ModelCosts {
  return assembleCosts(
    input,
    output,
    cacheWrite ?? input * CACHE_WRITE_MULTIPLIER_FROM_INPUT,
    cacheRead ?? input * CACHE_READ_MULTIPLIER_FROM_INPUT,
    fast,
  )
}

function vendorTupleToCosts(raw: SnapshotEntry): ModelCosts {
  const [input, output, cacheWrite, cacheRead, fast] = raw
  return vendorCosts(input, output, cacheWrite, cacheRead, fast)
}

function gapFillTupleToCosts(raw: SnapshotEntry): ModelCosts {
  const [input, output, cacheWrite, cacheRead, fast] = raw
  return gapFillCosts(input, output, cacheWrite, cacheRead, fast)
}

function applyBuiltinPriceOverrides(pricing: Map<string, ModelCosts>): Map<string, ModelCosts> {
  for (const [name, raw] of Object.entries(BUILTIN_PRICE_OVERRIDES)) {
    pricing.set(name, gapFillTupleToCosts(raw))
  }
  return pricing
}

function loadSnapshot(): Map<string, ModelCosts> {
  const map = new Map<string, ModelCosts>()
  for (const [name, raw] of Object.entries(snapshotData as unknown as Record<string, SnapshotEntry>)) {
    map.set(name, vendorTupleToCosts(raw))
  }
  return map
}

// Consulted only as the last resort, so a reseller's variant name cannot shadow a canonical entry.
const fallbackCosts: Map<string, ModelCosts> = (() => {
  const map = new Map<string, ModelCosts>()
  for (const [name, raw] of Object.entries(fallbackData as unknown as Record<string, SnapshotEntry>)) {
    const lk = name.toLowerCase()
    if (!map.has(lk)) map.set(lk, gapFillTupleToCosts(raw))
  }
  return map
})()

let pricingCache: Map<string, ModelCosts> = applyBuiltinPriceOverrides(loadSnapshot())
let capturedPricingCatalogue: PricingCatalogue | null = null

function getCachePath(cacheDir: string): string {
  return join(cacheDir, 'litellm-pricing.json')
}

// Guards against a corrupt catalogue: negative rates would subtract from totals, and the $1/token cap contains a
// decimal shift.
function safePerTokenRate(n: number | null | undefined): number | null {
  if (n === undefined || n === null || !Number.isFinite(n) || n < 0) return null
  if (n > 1) return 1
  return n
}

function parseLiteLLMEntry(entry: LiteLLMEntry): ModelCosts | null {
  const inputCost = safePerTokenRate(entry.input_cost_per_token)
  const outputCost = safePerTokenRate(entry.output_cost_per_token)
  if (inputCost === null || outputCost === null) return null
  return vendorCosts(
    inputCost,
    outputCost,
    safePerTokenRate(entry.cache_creation_input_token_cost),
    safePerTokenRate(entry.cache_read_input_token_cost),
    entry.provider_specific_entry?.fast,
  )
}

function mergeSnapshotFallbacks(pricing: Map<string, ModelCosts>): Map<string, ModelCosts> {
  for (const [name, costs] of loadSnapshot()) {
    if (!pricing.has(name)) pricing.set(name, costs)
  }
  return applyBuiltinPriceOverrides(pricing)
}

// Names providers emit that the catalogue does not index. Matched after the `provider/` prefix is stripped, so list
// only stripped forms.
const BUILTIN_ALIASES: Record<string, string> = {
  'anthropic--claude-4.6-opus': 'claude-opus-4-6',
  'anthropic--claude-4.6-sonnet': 'claude-sonnet-4-6',
  'anthropic--claude-4.5-opus': 'claude-opus-4-5',
  'anthropic--claude-4.5-sonnet': 'claude-sonnet-4-5',
  'anthropic--claude-4.5-haiku': 'claude-haiku-4-5',
  'claude-sonnet-4.6': 'claude-sonnet-4-6',
  'claude-sonnet-4.5': 'claude-sonnet-4-5',
  'claude-opus-4.7': 'claude-opus-4-7',
  'claude-opus-4.6': 'claude-opus-4-6',
  'claude-opus-4.5': 'claude-opus-4-5',
  'cursor-auto': 'claude-sonnet-4-5',
  'cursor-agent-auto': 'claude-sonnet-4-5',
  'copilot-auto': 'claude-sonnet-4-5',
  'copilot-openai-auto': 'gpt-5.3-codex',
  'copilot-anthropic-auto': 'claude-sonnet-4-5',
  'openai-codex:gpt-5.5': 'gpt-5.5',
  'ibm-bob-auto': 'claude-sonnet-4-5',
  'kiro-auto': 'claude-sonnet-4-5',
  'quickdesk-auto': 'claude-sonnet-4-5',
  'cline-auto': 'claude-sonnet-4-5',
  'openclaw-auto': 'claude-sonnet-4-5',
  'warp-auto-efficient': 'gpt-5.3-codex',
  'warp-auto-powerful': 'claude-opus-4-6',
  'grok-build': 'grok-build-0.1',
  'GPT-5.3 Codex (low reasoning)': 'gpt-5.3-codex',
  'GPT-5.3 Codex (medium reasoning)': 'gpt-5.3-codex',
  'GPT-5.3 Codex (high reasoning)': 'gpt-5.3-codex',
  'GPT-5.3 Codex (extra high reasoning)': 'gpt-5.3-codex',
  'Claude Sonnet 4.6': 'claude-sonnet-4-6',
  'Claude Sonnet 4.5': 'claude-sonnet-4-5',
  'Claude Haiku 4.5': 'claude-haiku-4-5',
  'Claude Opus 4.6': 'claude-opus-4-6',
  'claude-4-6-sonnet-high': 'claude-sonnet-4-6',
  'claude-4-6-sonnet-low': 'claude-sonnet-4-6',
  'claude-4-6-sonnet-medium': 'claude-sonnet-4-6',
  'claude-4-6-sonnet-high-fast': 'claude-sonnet-4-6',
  'claude-4-7-opus-xhigh': 'claude-opus-4-7',
  'claude-4-7-opus-xhigh-fast': 'claude-opus-4-7',
  'qwen-auto': 'claude-sonnet-4-5',
  'kimi-auto': 'kimi-k2-thinking',
  'kimi-code': 'kimi-k2-thinking',
  'kimi-for-coding': 'kimi-k2-thinking',
  k3: 'kimi-k3',
  // Kimi desktop and IDE runtime ids.
  'k3-agent': 'kimi-k3',
  'k2d6-agent': 'kimi-k2p6',
  'mimo-v2-flash': 'xiaomi/mimo-v2-flash',
  'kat-coder-pro-v1': 'kwaipilot/kat-coder-pro',
  // Cursor uses dot versions, tier-last names and reasoning suffixes that LiteLLM does not index; a missing alias
  // shows as $0.
  // Sources: https://cursor.com/docs/models and forum.cursor.com/t/154933.
  'claude-4-sonnet': 'claude-sonnet-4',
  'claude-4-sonnet-1m': 'claude-sonnet-4',
  'claude-4-sonnet-thinking': 'claude-sonnet-4-5',
  'claude-4.5-sonnet': 'claude-sonnet-4-5',
  'claude-4.5-sonnet-thinking': 'claude-sonnet-4-5',
  'claude-4.6-sonnet': 'claude-sonnet-4-6',
  'claude-4.6-sonnet-high': 'claude-sonnet-4-6',
  'claude-4.6-sonnet-low': 'claude-sonnet-4-6',
  'claude-4.6-sonnet-thinking': 'claude-sonnet-4-6',
  'claude-4.6-sonnet-high-thinking': 'claude-sonnet-4-6',
  'claude-4-opus': 'claude-opus-4',
  'claude-4.5-opus': 'claude-opus-4-5',
  'claude-4.5-opus-high': 'claude-opus-4-5',
  'claude-4.5-opus-low': 'claude-opus-4-5',
  'claude-4.5-opus-medium': 'claude-opus-4-5',
  'claude-4.5-opus-high-thinking': 'claude-opus-4-5',
  'claude-4.6-opus': 'claude-opus-4-6',
  'claude-4.6-opus-fast-mode': 'claude-opus-4-6',
  'claude-4.6-opus-high': 'claude-opus-4-6',
  'claude-4.6-opus-low': 'claude-opus-4-6',
  'claude-4.6-opus-medium': 'claude-opus-4-6',
  'claude-4.6-opus-high-thinking': 'claude-opus-4-6',
  'claude-4.7-opus': 'claude-opus-4-7',
  // Dash form, not dot: forum.cursor.com/t/158597.
  'claude-opus-4-7-thinking-high': 'claude-opus-4-7',
  'claude-4.5-haiku': 'claude-haiku-4-5',
  'claude-4.6-haiku': 'claude-haiku-4-5',
  // Keep Cursor's composer models out of this map: they have their own rates in BUILTIN_PRICE_OVERRIDES.
  // `gpt-5-fast` is GPT-5 behind a lower-latency endpoint.
  'gpt-5-fast': 'gpt-5',
  'gpt-4.1': 'gpt-4.1',
  'gpt-5.2-low': 'gpt-5',
  'gpt-5.1-codex-high': 'gpt-5.3-codex',
  // Antigravity ids; only the preview entries carry a price.
  'gemini-3.1-pro': 'gemini-3.1-pro-preview',
  'gemini-3-flash': 'gemini-3-flash-preview',
  'gemini-3.1-pro-high': 'gemini-3.1-pro-preview',
  'gemini-3.1-pro-low': 'gemini-3.1-pro-preview',
  'gemini-3-flash-agent': 'gemini-3-flash-preview',
  'gemini-3.5-flash-high': 'gemini-3.5-flash',
  'gemini-3.5-flash-medium': 'gemini-3.5-flash',
  'gemini-3.5-flash-low': 'gemini-3.5-flash',
  'Gemini 3.5 Flash (High)': 'gemini-3.5-flash',
  'Gemini 3.5 Flash (Medium)': 'gemini-3.5-flash',
  'Gemini 3.5 Flash (Low)': 'gemini-3.5-flash',
  'gemini-3-pro': 'gemini-3-pro-preview',
  'gemini-3.1-flash-image': 'gemini-3.1-flash-image-preview',
  'gemini-3.1-flash-lite': 'gemini-3.1-flash-lite-preview',
  // GLM-5.2 is not in LiteLLM: priced as its nearest sibling, GLM-5.1.
  'GLM-5.2': 'glm-5p1',
  // Hermes Agent stores the same id in lowercase.
  'glm-5.2': 'glm-5p1',
}

let userAliases: Record<string, string> = {}
let userPriceOverrides: Map<string, ModelCosts> = new Map()
let userPriceOverridesConfig: Record<string, PriceOverrideRates> = {}

export function setModelAliases(aliases: Record<string, string>): void {
  userAliases = { ...aliases }
  capturedPricingCatalogue = null
}

function priceOverrideRatePerToken(usdPerMillion: number | undefined): number | null {
  if (typeof usdPerMillion !== 'number') return null
  return safePerTokenRate(usdPerMillion / 1_000_000)
}

// Override rates are USD per 1,000,000 tokens; ModelCosts stores USD per token.
export function setPriceOverrides(overrides: Record<string, PriceOverrideRates>): void {
  const next = new Map<string, ModelCosts>()
  const nextConfig: Record<string, PriceOverrideRates> = {}
  for (const [model, rates] of Object.entries(overrides)) {
    if (!model || !rates || typeof rates !== 'object') continue
    nextConfig[model] = { ...rates }
    const input = priceOverrideRatePerToken(rates.input)
    const output = priceOverrideRatePerToken(rates.output)
    if (input === null || output === null) continue
    next.set(
      model,
      gapFillCosts(
        input,
        output,
        priceOverrideRatePerToken(rates.cacheCreation),
        priceOverrideRatePerToken(rates.cacheRead),
        undefined,
      ),
    )
  }
  userPriceOverrides = next
  userPriceOverridesConfig = nextConfig
  capturedPricingCatalogue = null
}

// Unlike an alias, a savings entry keeps the model's cost at $0 and only reports the spend avoided against a paid
// baseline.
let userLocalModelSavings: Record<string, string> = {}

export function setLocalModelSavings(mappings: Record<string, string>): void {
  userLocalModelSavings = { ...mappings }
}

export function getLocalSavingsBaseline(rawModel: string): string | undefined {
  return getLocalSavingsBaselinePure(userLocalModelSavings, rawModel)
}

export function captureLocalModelSavings(): LocalModelSavings {
  return Object.freeze({ ...userLocalModelSavings })
}

// `null` means no savings to record, not an error.
export function calculateLocalModelSavings(
  rawModel: string,
  inputTokens: number,
  outputTokens: number,
  cacheCreationTokens: number,
  cacheReadTokens: number,
  webSearchRequests: number,
  speed: 'standard' | 'fast' = 'standard',
  oneHourCacheCreationTokens = 0,
): { savingsUSD: number; baselineModel: string } | null {
  const baseline = getLocalSavingsBaseline(rawModel)
  if (!baseline) return null
  if (!getModelCosts(baseline)) return null
  const savingsUSD = calculateCost(
    baseline,
    inputTokens,
    outputTokens,
    cacheCreationTokens,
    cacheReadTokens,
    webSearchRequests,
    speed,
    oneHourCacheCreationTokens,
  )
  return { savingsUSD, baselineModel: baseline }
}

// Lets the daily cache detect a changed mapping. Entry order does not affect the hash.
export function getLocalModelSavingsConfigHash(): string {
  const keys = Object.keys(userLocalModelSavings).sort()
  if (keys.length === 0) return ''
  const parts = keys.map(k => `${k}\u0001${userLocalModelSavings[k]}`)
  return parts.join('\u0002')
}

export function getPriceOverridesConfigHash(): string {
  // Included so that a release which edits these prices invalidates cached daily costs.
  const builtin = `builtin:${JSON.stringify(BUILTIN_PRICE_OVERRIDES)}`
  const keys = Object.keys(userPriceOverridesConfig).sort()
  if (keys.length === 0) return builtin
  const parts = keys.map(k => {
    const rates = userPriceOverridesConfig[k]
    return [k, rates.input, rates.output, rates.cacheRead ?? '', rates.cacheCreation ?? ''].join('\u0001')
  })
  return [builtin, ...parts].join('\u0002')
}

// Directories whose sessions go through a subscription-backed proxy, already normalized.
let userProxyPaths: string[] = []

// Leading slashes are stripped because Claude keeps them in project paths and Codex does not.
// Case is folded only on macOS and Windows. Callers must drop a path that normalizes to empty, or it would match
// everything.
export function normalizeProxyPath(p: string): string {
  return normalizeProxyPathPure(p, process.platform !== 'darwin' && process.platform !== 'win32')
}

export function setProxyPaths(paths: string[]): void {
  userProxyPaths = (Array.isArray(paths) ? paths : [])
    .filter((p): p is string => typeof p === 'string')
    .map(normalizeProxyPath)
    .filter(p => p !== '')
}

export function isProxiedPath(cwd: string | undefined | null): boolean {
  return isProxiedPathPure(cwd, captureProxyPaths())
}

export function captureProxyPaths(): ProxyPathConfig {
  return {
    paths: Object.freeze([...userProxyPaths]),
    caseSensitive: process.platform !== 'darwin' && process.platform !== 'win32',
  }
}

// The session cache key must vary with this set, or a long-lived process serves attribution from stale config.
export function getProxyPathsConfigHash(): string {
  if (userProxyPaths.length === 0) return ''
  return [...userProxyPaths].sort().join('')
}

export function getModelCosts(model: string): ModelCosts | null {
  return getModelCostsPure(captureModelPricingCatalogue(), model)
}

export function isExpectedFreeModel(model: string): boolean {
  const catalogue = captureModelPricingCatalogue()
  const localSavings = captureLocalModelSavings()
  return isExpectedFreeModelPure(catalogue, localSavings, model)
}

export function findUnpricedModels(
  rows: Iterable<{ model: string; calls: number; cost: number; tokens?: number }>,
): UnpricedModelUsage[] {
  const catalogue = captureModelPricingCatalogue()
  const localSavings = captureLocalModelSavings()
  return findUnpricedModelsPure(catalogue, localSavings, rows)
}

const ROUTED_ID_SEGMENTS: ReadonlySet<string> = new Set([
  'openrouter',
  'accounts',
  'models',
  'vercel_ai_gateway',
  'vercel',
  'lambda_ai',
  'deepinfra',
  'aihubmix',
  'novita',
  'together_ai',
  'together',
  'fireworks_ai',
  'fireworks',
  'perplexity',
  'replicate',
  'nscale',
  'hyperbolic',
  'llamagate',
  'friendliai',
  'baseten',
  'nebius',
  'ovhcloud',
  'scaleway',
  'anyscale',
  'tensormesh',
  'gradient_ai',
  'inference-net',
  'publicai',
  'sambanova',
  'watsonx',
  'wandb',
  'v0',
  'cerebras',
  'gigachat',
  'oci',
  'cognition',
  'morph',
  'poolside',
  'snowflake',
  'writer',
  'sail',
  'inclusionai',
  'sdaia',
  'upstage',
  'anthropic',
  'openai',
  'google',
  'gemini',
  'vertex_ai',
  'xai',
  'x-ai',
  'meta-llama',
  'meta',
  'mistral',
  'mistralai',
  'deepseek',
  'deepseek-ai',
  'qwen',
  'qwencloud',
  'qwen_ai_platform',
  'alibaba',
  'bytedance',
  'baidu',
  'cohere',
  'ibm',
  'amazon',
  'nvidia',
  'zai',
  'z-ai',
  'zai-org',
  'moonshot',
  'moonshotai',
  'minimax',
  'xiaomi',
  'kwaipilot',
  'camel-ai',
])

function resolveAlias(model: string): string {
  if (Object.hasOwn(userAliases, model) && userAliases[model] !== undefined) return userAliases[model]
  if (Object.hasOwn(BUILTIN_ALIASES, model) && BUILTIN_ALIASES[model] !== undefined) return BUILTIN_ALIASES[model]
  const lowercase = model.toLowerCase()
  const lowercaseAlias = BUILTIN_ALIASES[lowercase]
  return lowercase !== model && lowercaseAlias !== undefined ? lowercaseAlias : model
}

type ContextWindowTier = {
  /**
   * Inclusive, in prompt tokens (input + cache read + cache write). LiteLLM names the field `above_200k`, but xAI
   * bills the higher rate from exactly 200k: https://docs.x.ai/developers/models/grok-4.6
   */
  promptTokensAtLeast: number
  /** Omitted fields keep the base rate. */
  rates: Partial<Pick<ModelCosts, 'inputCostPerToken' | 'outputCostPerToken' | 'cacheReadCostPerToken'>>
}

interface TierRule {
  /**
   * The vendor's own spelling, provider prefix included. Tier rates are absolute, so matching a stripped name would
   * replace a re-hoster's published card.
   */
  model: string
  tiers: readonly ContextWindowTier[]
}

// Add a row only for a spelling whose above-200k rates are published. A re-hoster without them stays on its flat
// card: under-counting beats inferring a price (ADR 0010).
// A bare id resolved through a stripped alias cannot be tiered, because the alias does not say which vendor
// published it.
const TIERED_PRICING: readonly TierRule[] = [
  {
    // From 200k prompt tokens the whole request bills at the higher card (docs.x.ai).
    model: 'xai/grok-4.6',
    tiers: [
      {
        promptTokensAtLeast: 200_000,
        rates: {
          inputCostPerToken: 4e-6,
          outputCostPerToken: 1.2e-5,
          cacheReadCostPerToken: 1e-6,
        },
      },
    ],
  },
  {
    // From Azure's own above-200k fields; that they equal xAI's is a coincidence. `us.xai.grok-4.6` publishes none,
    // so it has no row.
    model: 'azure_ai/grok-4.6',
    tiers: [
      {
        promptTokensAtLeast: 200_000,
        rates: {
          inputCostPerToken: 4e-6,
          outputCostPerToken: 1.2e-5,
          cacheReadCostPerToken: 1e-6,
        },
      },
    ],
  },
]

// The only resolver for tiered rates: billing and the Models audit must share it, or correctly priced rows show as
// estimates.
// A user price override always wins over a tier (ADR 0024).
export function getTieredModelCosts(model: string, promptTokens: number): ModelCosts | null {
  return getTieredModelCostsPure(captureModelPricingCatalogue(), model, promptTokens)
}

/** The capture is a copy, so a later refresh cannot change prices during a request. */
export function captureModelPricingCatalogue(): PricingCatalogue {
  if (capturedPricingCatalogue === null) {
    capturedPricingCatalogue = capturePricingCatalogue({
      prices: pricingCache,
      overrides: userPriceOverrides,
      builtinAliases: BUILTIN_ALIASES,
      userAliases,
      tiers: TIERED_PRICING,
      routedSegments: ROUTED_ID_SEGMENTS,
      fallbackPrices: fallbackCosts,
    })
  }
  return capturedPricingCatalogue
}

/** Call once per scan, before parser IO starts. Without `paths` the unpriced-model notice stays silent. */
export function captureScanPricing(paths?: AppPaths): ScanPricing {
  return createScanPricing(captureModelPricingCatalogue(), captureLocalModelSavings(), model =>
    warnAboutUnknownModel(model, paths),
  )
}

export function calculateCost(
  model: string,
  inputTokens: number,
  outputTokens: number,
  cacheCreationTokens: number,
  cacheReadTokens: number,
  webSearchRequests: number,
  speed: 'standard' | 'fast' = 'standard',
  oneHourCacheCreationTokens = 0,
  paths?: AppPaths,
): number {
  const catalogue = captureModelPricingCatalogue()
  const result = calculateCostResult(
    catalogue,
    model,
    inputTokens,
    outputTokens,
    cacheCreationTokens,
    cacheReadTokens,
    webSearchRequests,
    speed,
    oneHourCacheCreationTokens,
  )
  if (!result.priced) {
    warnAboutUnknownModel(model, paths)
  }
  return result.cost
}

export function getShortModelName(model: string): string {
  return getShortModelNamePure(model, resolveAlias)
}

export class PricingRefreshError extends Schema.TaggedError<PricingRefreshError>()('PricingRefreshError', {
  reason: Schema.Literals(['fetch', 'http', 'decode', 'cache']),
  message: Schema.String,
}) {}

export interface PricingEffectOptions {
  timeoutMs?: number
}

function describeErrorCause(cause: unknown): string {
  if (cause instanceof Error) {
    return cause.message
  }
  return String(cause)
}

function parseCachedPricingPayload(raw: string, ttlMs: number, nowMs: number): Map<string, ModelCosts> | null {
  let parsed: { timestamp: number; data: Record<string, ModelCosts> } | null = null
  try {
    parsed = JSON.parse(raw) as { timestamp: number; data: Record<string, ModelCosts> }
  } catch {
    return null
  }
  if (parsed === null || typeof parsed.timestamp !== 'number' || !parsed.data || typeof parsed.data !== 'object') {
    return null
  }
  if (nowMs - parsed.timestamp > ttlMs) return null
  return new Map(Object.entries(parsed.data))
}

function writeThroughPricingCache(pricing: Map<string, ModelCosts>): void {
  pricingCache = mergeSnapshotFallbacks(pricing)
  capturedPricingCatalogue = null
}

const loadCachedPricingEffect = Effect.fn('loadCachedPricingEffect')(function* (): Effect.fn.Return<
  Map<string, ModelCosts> | null,
  never,
  AppConfig | FileSystem.FileSystem
> {
  const fs = yield* FileSystem.FileSystem
  const cachePath = getCachePath(yield* configuredCacheDir)
  const raw = yield* Effect.uninterruptible(fs.readFileString(cachePath, 'utf-8')).pipe(
    Effect.orElseSucceed(() => null),
  )
  if (raw === null) {
    return null
  }
  const { pricingCacheTtlMs } = (yield* AppConfig).features
  const nowMs = yield* Clock.currentTimeMillis
  return parseCachedPricingPayload(raw, pricingCacheTtlMs, nowMs)
})

const fetchAndCachePricingEffect = Effect.fn('fetchAndCachePricingEffect')(function* (
  timeoutMs?: number,
): Effect.fn.Return<Map<string, ModelCosts>, PricingRefreshError, HttpFetch | AppConfig | FileSystem.FileSystem> {
  // Retried before `mapError`, which would erase the `reason` the retry guard reads. A non-2xx answer is not
  // retried.
  const response = yield* fetchJsonWithRetry(LITELLM_URL, {}, timeoutMs ?? DEFAULT_FETCH_TIMEOUT_MS).pipe(
    Effect.mapError(
      cause =>
        new PricingRefreshError({ reason: cause.reason === 'decode' ? 'decode' : 'fetch', message: cause.message }),
    ),
  )
  if (!response.ok) {
    return yield* new PricingRefreshError({ reason: 'http', message: `HTTP ${response.status}` })
  }
  const unknownData = response.body
  const data = yield* decodePricingData(unknownData).pipe(
    Effect.mapError(
      cause =>
        new PricingRefreshError({
          reason: 'decode',
          message: describeErrorCause(cause),
        }),
    ),
  )
  const pricing = new Map<string, ModelCosts>()
  for (const [name, rawEntry] of Object.entries(data)) {
    const entry = decodeLiteLLMEntry(rawEntry)
    if (Option.isNone(entry)) continue
    const costs = parseLiteLLMEntry(entry.value)
    if (!costs) continue
    pricing.set(name, costs)
    // A direct row must win over a stripped alias: re-hosters are often listed before the vendor and would claim
    // the bare name with their rates.
    // So the direct `set` is unconditional and the alias `set` guarded. Keep in step with `buildSnapshot` in
    // `scripts/bundle-litellm.mjs`.
    const stripped = name.replace(/^[^/]+\//, '')
    if (stripped !== name && !pricing.has(stripped)) pricing.set(stripped, costs)
  }
  const cacheError = (cause: unknown) =>
    new PricingRefreshError({ reason: 'cache', message: describeErrorCause(cause) })
  const fs = yield* FileSystem.FileSystem
  const cacheDir = yield* configuredCacheDir
  yield* Effect.uninterruptible(fs.makeDirectory(cacheDir, { recursive: true })).pipe(Effect.mapError(cacheError))
  const timestamp = yield* Clock.currentTimeMillis
  yield* writeFileAtomic(getCachePath(cacheDir), JSON.stringify({ timestamp, data: Object.fromEntries(pricing) })).pipe(
    Effect.mapError(cacheError),
  )
  return pricing
})

/** Never fails: disk cache, then a live fetch, then the bundled snapshot. */
export const loadPricingEffect = Effect.fn('loadPricingEffect')(function* (
  options: PricingEffectOptions = {},
): Effect.fn.Return<void, never, HttpFetch | AppConfig | FileSystem.FileSystem> {
  const cached = yield* loadCachedPricingEffect()
  if (cached) {
    yield* Effect.sync(() => writeThroughPricingCache(cached))
    return
  }
  const fetched = yield* fetchAndCachePricingEffect(options.timeoutMs).pipe(Effect.catch(() => Effect.succeed(null)))
  if (fetched === null) {
    // The bundled snapshot is already loaded.
    return
  }
  yield* Effect.sync(() => writeThroughPricingCache(fetched))
})

export const refreshPricingNowEffect = Effect.fn('refreshPricingNowEffect')(function* (
  options: PricingEffectOptions = {},
): Effect.fn.Return<void, PricingRefreshError, HttpFetch | AppConfig | FileSystem.FileSystem> {
  const pricing = yield* fetchAndCachePricingEffect(options.timeoutMs)
  yield* Effect.sync(() => writeThroughPricingCache(pricing))
})
