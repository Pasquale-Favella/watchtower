import * as Schema from 'effect/Schema'
import * as SchemaGetter from 'effect/SchemaGetter'

import { toolCallSchema } from './pipeline.js'
import { fileVerdictSchema } from './port.js'

/** Rejects NaN and infinities: a NaN cost would serialize as null. */
const finiteNumber = Schema.Number.pipe(Schema.check(Schema.isFinite()))

/**
 * Same semantics as `Number(input)`, so null and empty text become 0. `Number(symbol)` throws,
 * which would be a defect instead of a decode failure.
 */
const num = Schema.Unknown.pipe(
  Schema.decodeTo(finiteNumber, {
    decode: SchemaGetter.transform((value: unknown) => (typeof value === 'symbol' ? Number.NaN : Number(value))),
    encode: SchemaGetter.transform((value: number) => value),
  }),
)

/** An absent key, null and undefined all decode to undefined. */
const nullish = <S extends Schema.Constraint>(schema: S) =>
  Schema.optional(Schema.NullOr(schema)).pipe(
    Schema.decodeTo(Schema.optional(schema), {
      decode: SchemaGetter.transform((value: S['Type'] | null | undefined) => value ?? undefined),
      encode: SchemaGetter.transform((value: S['Type'] | undefined) => value ?? null),
    }),
  )

const nullTo = <S extends Schema.Constraint>(schema: S, fallback: S['Type']) =>
  Schema.NullOr(schema).pipe(
    Schema.decodeTo(schema, {
      decode: SchemaGetter.transform((value: S['Type'] | null) => value ?? fallback),
      encode: SchemaGetter.transform((value: S['Type']) => value),
    }),
  )

// `*_json` columns are JSON text. A malformed cell becomes a SchemaError, not a defect.
// `Schema.mutable` keeps the decoded arrays assignable to the wire types.

const stringArrayJson = Schema.fromJsonString(Schema.mutable(Schema.Array(Schema.String)))
const stringRecordJson = Schema.fromJsonString(Schema.Record(Schema.String, Schema.String))
const toolCallMatrixJson = Schema.fromJsonString(
  Schema.mutable(Schema.Array(Schema.mutable(Schema.Array(toolCallSchema)))),
)

// `Schema.encodeKeys` renames top-level keys only; `ledgerSourceRowSchema` also groups columns, so
// it uses an explicit `decodeTo`.

/**
 * Identity codecs only: `decodeTo` bridges to this struct's encoded side, so a transforming field
 * would break the mapping. `dev`/`ino` stay strings because NTFS inodes exceed 2^53.
 */
const ledgerSourceRowDecoded = Schema.Struct({
  id: finiteNumber,
  provider: Schema.String,
  envFingerprint: Schema.String,
  filePath: Schema.String,
  repoUrl: Schema.optional(Schema.String),
  project: Schema.optional(Schema.String),
  fingerprint: Schema.Struct({
    dev: Schema.optional(Schema.String),
    ino: Schema.optional(Schema.String),
    mtimeMs: Schema.optional(finiteNumber),
    sizeBytes: Schema.optional(finiteNumber),
  }),
  lastPortedAt: Schema.optional(Schema.String),
})
type LedgerSourceRowDecoded = Schema.Schema.Type<typeof ledgerSourceRowDecoded>

const ledgerSourceRowEncoded = Schema.Struct({
  id: num,
  provider: Schema.String,
  env_fingerprint: Schema.String,
  file_path: Schema.String,
  repo_url: nullish(Schema.String),
  project: nullish(Schema.String),
  fingerprint_dev: nullish(Schema.String),
  fingerprint_ino: nullish(Schema.String),
  fingerprint_mtime_ms: nullish(finiteNumber),
  fingerprint_size_bytes: nullish(finiteNumber),
  last_ported_at: nullish(Schema.String),
})
type LedgerSourceRowEncoded = Schema.Schema.Type<typeof ledgerSourceRowEncoded>

export const ledgerSourceRowSchema = ledgerSourceRowEncoded.pipe(
  Schema.decodeTo<typeof ledgerSourceRowDecoded, typeof ledgerSourceRowEncoded>(ledgerSourceRowDecoded, {
    decode: SchemaGetter.transform((r: LedgerSourceRowEncoded): LedgerSourceRowDecoded => ({
      id: r.id,
      provider: r.provider,
      envFingerprint: r.env_fingerprint,
      filePath: r.file_path,
      repoUrl: r.repo_url,
      project: r.project,
      fingerprint: {
        dev: r.fingerprint_dev,
        ino: r.fingerprint_ino,
        mtimeMs: r.fingerprint_mtime_ms,
        sizeBytes: r.fingerprint_size_bytes,
      },
      lastPortedAt: r.last_ported_at,
    })),
    // Nothing encodes these rows today, but a one-way codec would make `encodeSync` a defect.
    encode: SchemaGetter.transform((r: LedgerSourceRowDecoded): LedgerSourceRowEncoded => ({
      id: r.id,
      provider: r.provider,
      env_fingerprint: r.envFingerprint,
      file_path: r.filePath,
      repo_url: r.repoUrl,
      project: r.project,
      fingerprint_dev: r.fingerprint.dev,
      fingerprint_ino: r.fingerprint.ino,
      fingerprint_mtime_ms: r.fingerprint.mtimeMs,
      fingerprint_size_bytes: r.fingerprint.sizeBytes,
      last_ported_at: r.lastPortedAt,
    })),
  }),
)
export type LedgerSourceRow = Schema.Schema.Type<typeof ledgerSourceRowSchema>

export const ledgerSessionRowSchema = Schema.Struct({
  sourceId: num,
  sessionId: Schema.String,
  project: Schema.NullOr(Schema.String),
  projectPath: Schema.NullOr(Schema.String),
  workingDirectory: Schema.NullOr(Schema.String),
  canonicalProject: Schema.NullOr(Schema.String),
  canonicalCwd: Schema.NullOr(Schema.String),
  agentType: Schema.NullOr(Schema.String),
  title: Schema.NullOr(Schema.String),
  prLinks: stringArrayJson,
  isSidechain: num,
  parentSessionId: Schema.NullOr(Schema.String),
  agentSpawnLinks: stringRecordJson,
  mcpInventory: stringArrayJson,
  ambiguousSpawnAgentIds: stringArrayJson,
  everHadBranch: num,
}).pipe(
  Schema.encodeKeys({
    sourceId: 'source_id',
    sessionId: 'session_id',
    projectPath: 'project_path',
    workingDirectory: 'working_directory',
    canonicalProject: 'canonical_project',
    canonicalCwd: 'canonical_cwd',
    agentType: 'agent_type',
    prLinks: 'pr_links_json',
    isSidechain: 'is_sidechain',
    parentSessionId: 'parent_session_id',
    agentSpawnLinks: 'agent_spawn_links_json',
    mcpInventory: 'mcp_inventory_json',
    ambiguousSpawnAgentIds: 'ambiguous_spawn_agent_ids_json',
    everHadBranch: 'ever_had_branch',
  }),
)
export type LedgerSessionRow = Schema.Schema.Type<typeof ledgerSessionRowSchema>

export const ledgerTurnRowSchema = Schema.Struct({
  sourceId: num,
  sessionId: Schema.String,
  turnIndex: num,
  timestamp: Schema.String,
  // Nullable in the table but required on `ClassifiedTurn`.
  userMessage: nullTo(Schema.String, ''),
  gitBranch: Schema.NullOr(Schema.String),
  prRefs: stringArrayJson,
  spawnToolUseIds: stringArrayJson,
  category: Schema.String,
  subCategory: Schema.NullOr(Schema.String),
  retries: num,
  hasEdits: num,
}).pipe(
  Schema.encodeKeys({
    sourceId: 'source_id',
    sessionId: 'session_id',
    turnIndex: 'turn_index',
    userMessage: 'user_message',
    gitBranch: 'git_branch',
    prRefs: 'pr_refs_json',
    spawnToolUseIds: 'spawn_tool_use_ids_json',
    subCategory: 'sub_category',
    hasEdits: 'has_edits',
  }),
)
export type LedgerTurnRow = Schema.Schema.Type<typeof ledgerTurnRowSchema>

export const ledgerCallRowSchema = Schema.Struct({
  sourceId: num,
  sessionId: Schema.String,
  turnIndex: num,
  callIndex: num,
  callKey: Schema.String,
  dedupKey: Schema.NullOr(Schema.String),
  provider: Schema.String,
  model: Schema.String,
  timestamp: Schema.String,
  // `Schema.Literal` takes one argument and silently drops the rest.
  speed: Schema.Literals(['standard', 'fast']),
  project: Schema.NullOr(Schema.String),
  projectPath: Schema.NullOr(Schema.String),
  workingDirectory: Schema.NullOr(Schema.String),
  baseCostUSD: num,
  isEstimated: num,
  savingsUSD: num,
  savingsBaselineModel: Schema.NullOr(Schema.String),
  inputTokens: num,
  outputTokens: num,
  cacheCreationInputTokens: num,
  cacheReadInputTokens: num,
  cachedInputTokens: num,
  reasoningTokens: num,
  webSearchRequests: num,
  cacheCreationOneHourTokens: num,
  agentType: Schema.NullOr(Schema.String),
  tools: stringArrayJson,
  mcpTools: stringArrayJson,
  skills: stringArrayJson,
  subagentTypes: stringArrayJson,
  bashCommands: stringArrayJson,
  toolSequence: toolCallMatrixJson,
  locAdded: Schema.NullOr(finiteNumber),
  locRemoved: Schema.NullOr(finiteNumber),
  interrupted: num,
  userModified: num,
  toolErrors: Schema.NullOr(finiteNumber),
  editFailed: Schema.NullOr(finiteNumber),
}).pipe(
  Schema.encodeKeys({
    sourceId: 'source_id',
    sessionId: 'session_id',
    turnIndex: 'turn_index',
    callIndex: 'call_index',
    callKey: 'call_key',
    dedupKey: 'dedup_key',
    projectPath: 'project_path',
    workingDirectory: 'working_directory',
    baseCostUSD: 'base_cost_usd',
    isEstimated: 'is_estimated',
    savingsUSD: 'savings_usd',
    savingsBaselineModel: 'savings_baseline_model',
    inputTokens: 'input_tokens',
    outputTokens: 'output_tokens',
    cacheCreationInputTokens: 'cache_creation_input_tokens',
    cacheReadInputTokens: 'cache_read_input_tokens',
    cachedInputTokens: 'cached_input_tokens',
    reasoningTokens: 'reasoning_tokens',
    webSearchRequests: 'web_search_requests',
    cacheCreationOneHourTokens: 'cache_creation_one_hour_tokens',
    agentType: 'agent_type',
    tools: 'tools_json',
    mcpTools: 'mcp_tools_json',
    skills: 'skills_json',
    subagentTypes: 'subagent_types_json',
    bashCommands: 'bash_commands_json',
    toolSequence: 'tool_sequence_json',
    locAdded: 'loc_added',
    locRemoved: 'loc_removed',
    userModified: 'user_modified',
    toolErrors: 'tool_errors',
    editFailed: 'edit_failed',
  }),
)
export type LedgerCallRow = Schema.Schema.Type<typeof ledgerCallRowSchema>

export const portResultSchema = Schema.Struct({
  verdict: fileVerdictSchema,
  sourceId: Schema.NullOr(finiteNumber),
  inserted: Schema.Struct({
    sessions: finiteNumber,
    turns: finiteNumber,
    calls: finiteNumber,
  }),
})
export type PortResult = Schema.Schema.Type<typeof portResultSchema>

export const modelAliasSchema = Schema.Struct({
  model: Schema.String,
  aliasOf: Schema.String,
})
export type ModelAlias = Schema.Schema.Type<typeof modelAliasSchema>

export const priceOverrideSchema = Schema.Struct({
  model: Schema.String,
  inputPricePerMillion: finiteNumber,
  outputPricePerMillion: finiteNumber,
})
export type PriceOverride = Schema.Schema.Type<typeof priceOverrideSchema>

export const currencyRateSchema = Schema.Struct({
  code: Schema.String,
  symbol: Schema.String,
  rate: finiteNumber,
  updatedAt: Schema.String,
})
export type CurrencyRate = Schema.Schema.Type<typeof currencyRateSchema>

export const modelAliasRowSchema = Schema.Struct({
  model: Schema.String,
  aliasOf: Schema.String,
}).pipe(Schema.encodeKeys({ aliasOf: 'alias_of' }))
export type ModelAliasRow = Schema.Schema.Type<typeof modelAliasRowSchema>

export const priceOverrideRowSchema = Schema.Struct({
  model: Schema.String,
  inputPricePerMillion: finiteNumber,
  outputPricePerMillion: finiteNumber,
}).pipe(
  Schema.encodeKeys({
    inputPricePerMillion: 'input_price_per_million',
    outputPricePerMillion: 'output_price_per_million',
  }),
)
export type PriceOverrideRow = Schema.Schema.Type<typeof priceOverrideRowSchema>

export const currencyRateRowSchema = Schema.Struct({
  code: Schema.String,
  symbol: Schema.String,
  rate: finiteNumber,
  updatedAt: Schema.String,
}).pipe(Schema.encodeKeys({ updatedAt: 'updated_at' }))
export type CurrencyRateRow = Schema.Schema.Type<typeof currencyRateRowSchema>
