import type { LedgerCallRow } from '@watchtower/shared/schemas/ledger'
import * as Schema from 'effect/Schema'
import * as SchemaGetter from 'effect/SchemaGetter'

// Mirrors the private column helpers of the shared ledger schemas; keep the semantics equal.

const stringArrayJson = Schema.fromJsonString(Schema.mutable(Schema.Array(Schema.String)))
const toolCall = Schema.Struct({
  tool: Schema.String,
  file: Schema.optional(Schema.String),
  command: Schema.optional(Schema.String),
})
const toolCallMatrixJson = Schema.fromJsonString(Schema.mutable(Schema.Array(Schema.mutable(Schema.Array(toolCall)))))

/** `Number(symbol)` throws, which would be a defect instead of a decode failure. */
const num = Schema.Unknown.pipe(
  Schema.decodeTo(Schema.Number.pipe(Schema.check(Schema.isFinite())), {
    decode: SchemaGetter.transform((value: unknown) => (typeof value === 'symbol' ? Number.NaN : Number(value))),
    encode: SchemaGetter.transform((value: number) => value),
  }),
)

export type LedgerCallFactsRow = Omit<
  LedgerCallRow,
  | 'callKey'
  | 'projectPath'
  | 'agentType'
  | 'locAdded'
  | 'locRemoved'
  | 'interrupted'
  | 'userModified'
  | 'toolErrors'
  | 'editFailed'
>

export const ledgerLifetimeModelSchema = Schema.Struct({
  sourceId: num,
  model: Schema.String,
})

export type LedgerLifetimeModelRow = Schema.Schema.Type<typeof ledgerLifetimeModelSchema>

/**
 * Only the columns the views read: wide rows dominate query time on large ledgers. There is no
 * narrow turn read because every `ledger_turn` column has a reader, and PR-ref fallback needs
 * `user_message`.
 */
/**
 * Not annotated as `Schema.Schema<LedgerCallFactsRow>`: that widens `DecodingServices` to `unknown`
 * and leaks into the port requirements.
 */
const ledgerCallFactsShape = Schema.Struct({
  sourceId: num,
  sessionId: Schema.String,
  turnIndex: num,
  callIndex: num,
  dedupKey: Schema.NullOr(Schema.String),
  provider: Schema.String,
  model: Schema.String,
  timestamp: Schema.String,
  speed: Schema.Literals(['standard', 'fast']),
  project: Schema.NullOr(Schema.String),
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
  tools: stringArrayJson,
  mcpTools: stringArrayJson,
  skills: stringArrayJson,
  subagentTypes: stringArrayJson,
  bashCommands: stringArrayJson,
  toolSequence: toolCallMatrixJson,
})

/** Fails to compile when the schema drifts from `LedgerCallFactsRow`. */
const ledgerCallFactsShapeIsTheNarrowRow: LedgerCallFactsRow = null as unknown as Schema.Schema.Type<
  typeof ledgerCallFactsShape
>
void ledgerCallFactsShapeIsTheNarrowRow

export const ledgerCallFactsRowSchema = ledgerCallFactsShape.pipe(
  Schema.encodeKeys({
    sourceId: 'source_id',
    sessionId: 'session_id',
    turnIndex: 'turn_index',
    callIndex: 'call_index',
    dedupKey: 'dedup_key',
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
    tools: 'tools_json',
    mcpTools: 'mcp_tools_json',
    skills: 'skills_json',
    subagentTypes: 'subagent_types_json',
    bashCommands: 'bash_commands_json',
    toolSequence: 'tool_sequence_json',
  }),
)

export const ledgerCallDiagnosticsRowSchema = Schema.Struct({
  sourceId: num,
  sessionId: Schema.String,
  turnIndex: num,
  callIndex: num,
  interrupted: num,
  userModified: num,
  toolErrors: Schema.NullOr(Schema.Finite),
  editFailed: Schema.NullOr(Schema.Finite),
}).pipe(
  Schema.encodeKeys({
    sourceId: 'source_id',
    sessionId: 'session_id',
    turnIndex: 'turn_index',
    callIndex: 'call_index',
    userModified: 'user_modified',
    toolErrors: 'tool_errors',
    editFailed: 'edit_failed',
  }),
)
export type LedgerCallDiagnosticsRow = Schema.Schema.Type<typeof ledgerCallDiagnosticsRowSchema>
