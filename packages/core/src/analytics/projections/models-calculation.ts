import type {
  AuditRow,
  ModelReportRow,
  ModelsConfig,
  ModelsPayload,
  RowOverride,
} from '@watchtower/shared/schemas/models'

import type { SessionSummary, TaskCategory } from '../../domain/observations/types.js'
import { getShortModelName } from '../../domain/pricing/model-names.js'
import {
  calculateRepricedCostResult,
  createPricingConfigLookup,
  getTieredModelCosts,
  type ModelCosts,
  type PricingCatalogue,
  type PricingConfigLookup,
  resolveModelNameAlias,
} from '../../domain/pricing/pricing-calculation.js'
import { billableOutputTokens } from '../../ingestion/normalization/billable-output.js'
type ParsedCall = SessionSummary['turns'][number]['assistantCalls'][number]

interface ModelBucket {
  provider: string
  model: string
  category: string | null
  inputTokens: number
  outputTokens: number
  cacheWriteTokens: number
  cacheReadTokens: number
  costUSD: number
  savingsUSD: number
  savingsBaselineModel: string
  calls: number
  sources: Set<string>
}

interface AuditBucket {
  provider: string
  model: string
  calls: number
  attributedCostUSD: number
  cacheReadDisplayed: number
  /** Billable output, so the displayed tokens match the cost computed from them. */
  outputDisplayed: number
  raw: AuditRow['raw']
}

function modelKey(provider: string, model: string): string {
  return `${provider}\u0000${model}`
}

function bucketKey(provider: string, model: string, category: string | null): string {
  return `${modelKey(provider, model)}\u0000${category ?? ''}`
}

function modelBucketFor(
  map: Map<string, ModelBucket>,
  key: string,
  provider: string,
  model: string,
  category: string | null,
): ModelBucket {
  let bucket = map.get(key)
  if (!bucket) {
    bucket = {
      provider,
      model,
      category,
      inputTokens: 0,
      outputTokens: 0,
      cacheWriteTokens: 0,
      cacheReadTokens: 0,
      costUSD: 0,
      savingsUSD: 0,
      savingsBaselineModel: '',
      calls: 0,
      sources: new Set<string>(),
    }
    map.set(key, bucket)
  }
  return bucket
}

function accumulate(
  bucket: ModelBucket,
  inputTokens: number,
  outputTokens: number,
  cacheWriteTokens: number,
  cacheReadTokens: number,
  costUSD: number,
  savingsUSD: number,
  savingsBaselineModel: string,
): void {
  bucket.inputTokens += inputTokens
  bucket.outputTokens += outputTokens
  bucket.cacheWriteTokens += cacheWriteTokens
  bucket.cacheReadTokens += cacheReadTokens
  bucket.costUSD += costUSD
  bucket.savingsUSD += savingsUSD
  if (!bucket.savingsBaselineModel && savingsBaselineModel) bucket.savingsBaselineModel = savingsBaselineModel
  bucket.calls += 1
}

/**
 * Codex and Copilot already include reasoning in `outputTokens`: adding `reasoningTokens` here
 * would show and charge more than was billed.
 */
function displayOutputTokens(call: ParsedCall): number {
  return billableOutputTokens(call.provider || 'unknown', call.usage.outputTokens, call.usage.reasoningTokens)
}

/**
 * Anthropic `cacheReadInputTokens` and OpenAI `cachedInputTokens` are the same count; a provider
 * may fill one or both.
 */
function callCacheReadTokens(call: ParsedCall): number {
  return Math.max(call.usage.cacheReadInputTokens, call.usage.cachedInputTokens)
}

/**
 * Same order as the aggregation: a price override wins, then the alias target rates (the scan
 * priced the raw name, often at $0), then the recorded cost.
 */
function resolveCallCost(
  call: ParsedCall,
  effectiveModel: string,
  pricingConfig: PricingConfigLookup,
  catalogue: PricingCatalogue,
): number {
  return calculateRepricedCostResult(catalogue, pricingConfig, {
    model: call.model,
    effectiveModel,
    inputTokens: call.usage.inputTokens,
    outputTokens: displayOutputTokens(call),
    cacheWriteTokens: call.usage.cacheCreationInputTokens,
    cacheReadTokens: callCacheReadTokens(call),
    webSearchRequests: call.usage.webSearchRequests,
    speed: call.speed,
    recordedCost: call.costUSD,
  }).cost
}

/**
 * Must resolve rates like `resolveCallCost`: any residual against the attributed cost shows as an
 * "est" badge. An override has no cache or web rates and no context tier. Billing tiers per call
 * but `promptTokens` is the bucket's, so a bucket straddling the threshold keeps a residual (ADR
 * 0033).
 */
function auditRatesFor(
  effectiveModel: string,
  promptTokens: number,
  pricingConfig: PricingConfigLookup,
  catalogue: PricingCatalogue,
): ModelCosts | null {
  const override = pricingConfig.findOverride(effectiveModel)
  if (override) {
    return {
      inputCostPerToken: override.inputPricePerMillion / 1_000_000,
      outputCostPerToken: override.outputPricePerMillion / 1_000_000,
      cacheWriteCostPerToken: 0,
      cacheReadCostPerToken: 0,
      webSearchCostPerRequest: 0,
      fastMultiplier: 1,
    }
  }
  return getTieredModelCosts(catalogue, effectiveModel, promptTokens)
}

function rowOverrideFor(
  effectiveModel: string,
  pricingConfig: PricingConfigLookup,
): { override: RowOverride } | Record<string, never> {
  const found = pricingConfig.findOverride(effectiveModel)
  return found
    ? {
        override: {
          inputPricePerMillion: found.inputPricePerMillion,
          outputPricePerMillion: found.outputPricePerMillion,
        },
      }
    : {}
}

export function calculateModelsPayload(
  sessions: SessionSummary[],
  config: ModelsConfig,
  catalogue: PricingCatalogue,
): ModelsPayload {
  const pricingConfig = createPricingConfigLookup(config.aliases, config.overrides)

  const modelBuckets = new Map<string, ModelBucket>()
  const taskBuckets = new Map<string, ModelBucket>()
  const auditBuckets = new Map<string, AuditBucket>()
  const perModelTotalCost = new Map<string, number>()

  for (const session of sessions) {
    for (const turn of session.turns) {
      for (const call of turn.assistantCalls) {
        const provider = call.provider || 'unknown'
        // Audit rows keep the raw model identity; the other lenses use the merged one.
        const rawModel = call.rawModel ?? call.model ?? 'unknown'
        const resolved = pricingConfig.resolveAlias(rawModel)
        const model = resolved !== rawModel ? resolved : (call.model ?? 'unknown')
        const category: TaskCategory = turn.category

        const input = call.usage.inputTokens
        const output = displayOutputTokens(call)
        const cacheWrite = call.usage.cacheCreationInputTokens
        const cacheRead = callCacheReadTokens(call)
        const cost = resolveCallCost(call, model, pricingConfig, catalogue)
        const savings = call.savingsUSD ?? 0
        const baseline = call.savingsBaselineModel ?? ''

        const mb = modelBucketFor(modelBuckets, bucketKey(provider, model, null), provider, model, null)
        accumulate(mb, input, output, cacheWrite, cacheRead, cost, savings, baseline)
        if (rawModel !== model) mb.sources.add(rawModel)

        perModelTotalCost.set(modelKey(provider, model), (perModelTotalCost.get(modelKey(provider, model)) ?? 0) + cost)

        const tb = modelBucketFor(taskBuckets, bucketKey(provider, model, category), provider, model, category)
        accumulate(tb, input, output, cacheWrite, cacheRead, cost, savings, baseline)
        if (rawModel !== model) tb.sources.add(rawModel)

        const ak = bucketKey(provider, rawModel, null)
        let ab = auditBuckets.get(ak)
        if (!ab) {
          ab = {
            provider,
            model: rawModel,
            calls: 0,
            attributedCostUSD: 0,
            cacheReadDisplayed: 0,
            outputDisplayed: 0,
            raw: {
              inputTokens: 0,
              outputTokens: 0,
              reasoningTokens: 0,
              cacheCreationInputTokens: 0,
              cacheReadInputTokens: 0,
              cachedInputTokens: 0,
              webSearchRequests: 0,
            },
          }
          auditBuckets.set(ak, ab)
        }
        ab.raw.inputTokens += call.usage.inputTokens
        ab.raw.outputTokens += call.usage.outputTokens
        ab.raw.reasoningTokens += call.usage.reasoningTokens
        ab.raw.cacheCreationInputTokens += call.usage.cacheCreationInputTokens
        ab.raw.cacheReadInputTokens += call.usage.cacheReadInputTokens
        ab.raw.cachedInputTokens += call.usage.cachedInputTokens
        ab.raw.webSearchRequests += call.usage.webSearchRequests
        ab.cacheReadDisplayed += cacheRead
        ab.outputDisplayed += output
        ab.attributedCostUSD += cost
        ab.calls += 1
      }
    }
  }

  const rowFrom = (b: ModelBucket): ModelReportRow => ({
    provider: b.provider,
    model: b.model,
    modelDisplayName: getShortModelName(b.model, name => resolveModelNameAlias(catalogue, name)),
    category: b.category,
    inputTokens: b.inputTokens,
    outputTokens: b.outputTokens,
    cacheWriteTokens: b.cacheWriteTokens,
    cacheReadTokens: b.cacheReadTokens,
    totalTokens: b.inputTokens + b.outputTokens + b.cacheWriteTokens + b.cacheReadTokens,
    costUSD: b.costUSD,
    savingsUSD: b.savingsUSD,
    savingsBaselineModel: b.savingsBaselineModel,
    calls: b.calls,
    ...(b.sources.size > 0 ? { sourceModels: [...b.sources].sort() } : {}),
    ...rowOverrideFor(b.model, pricingConfig),
  })

  const byModel: ModelReportRow[] = []
  for (const bucket of modelBuckets.values()) {
    byModel.push(rowFrom(bucket))
  }
  byModel.sort((a, b) => b.costUSD + b.savingsUSD - (a.costUSD + a.savingsUSD))

  const byTask: ModelReportRow[] = []
  for (const bucket of taskBuckets.values()) {
    byTask.push(rowFrom(bucket))
  }
  // The renderer blanks repeated provider/model cells, so rows of one group must stay adjacent.
  byTask.sort((a, b) => {
    const aTotal = perModelTotalCost.get(modelKey(a.provider, a.model)) ?? 0
    const bTotal = perModelTotalCost.get(modelKey(b.provider, b.model)) ?? 0
    if (aTotal !== bTotal) return bTotal - aTotal
    if (a.provider !== b.provider) return a.provider.localeCompare(b.provider)
    if (a.model !== b.model) return a.model.localeCompare(b.model)
    return b.costUSD + b.savingsUSD - (a.costUSD + a.savingsUSD)
  })

  const audit: AuditRow[] = []
  for (const bucket of auditBuckets.values()) {
    const displayed = {
      inputTokens: bucket.raw.inputTokens,
      outputTokens: bucket.outputDisplayed,
      cacheWriteTokens: bucket.raw.cacheCreationInputTokens,
      cacheReadTokens: bucket.cacheReadDisplayed,
    }
    const effectiveModel = pricingConfig.resolveAlias(bucket.model)
    // The same three components `calculateCost` sums to pick the context tier.
    const promptTokens = displayed.inputTokens + displayed.cacheReadTokens + displayed.cacheWriteTokens
    const rates = auditRatesFor(effectiveModel, promptTokens, pricingConfig, catalogue)
    const cost = {
      input: rates ? displayed.inputTokens * rates.inputCostPerToken : 0,
      output: rates ? displayed.outputTokens * rates.outputCostPerToken : 0,
      cacheWrite: rates ? displayed.cacheWriteTokens * rates.cacheWriteCostPerToken : 0,
      cacheRead: rates ? displayed.cacheReadTokens * rates.cacheReadCostPerToken : 0,
      webSearch: rates ? bucket.raw.webSearchRequests * rates.webSearchCostPerRequest : 0,
      recomputedTotalUSD: 0,
    }
    cost.recomputedTotalUSD = cost.input + cost.output + cost.cacheWrite + cost.cacheRead + cost.webSearch
    audit.push({
      provider: bucket.provider,
      model: bucket.model,
      modelDisplayName: getShortModelName(bucket.model, name => resolveModelNameAlias(catalogue, name)),
      calls: bucket.calls,
      raw: { ...bucket.raw },
      displayed,
      rates,
      cost,
      attributedCostUSD: bucket.attributedCostUSD,
      ...(effectiveModel !== bucket.model ? { aliasOf: effectiveModel } : {}),
      ...rowOverrideFor(effectiveModel, pricingConfig),
    })
  }
  audit.sort((a, b) => b.attributedCostUSD - a.attributedCostUSD)

  return { byModel, byTask, audit }
}
