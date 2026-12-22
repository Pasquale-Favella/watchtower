// The store and the CLI journal (events.jsonl) describe the same requests, so usage is reconciled between them and
// any error must under-report, never invent spend.
// VS Code writes agent-traces.db only with `github.copilot.chat.otel.enabled` and
// `github.copilot.chat.otel.dbSpanExporter.enabled`. It holds chat and agent spans, no inline completions:
// https://github.com/microsoft/vscode/issues/315901

import type { DateRange } from '@watchtower/core/domain/observations/types'
import type { ScanPricing } from '@watchtower/core/domain/pricing/scan-pricing'
import { billableOutputTokens } from '@watchtower/core/ingestion/normalization/billable-output'
import { extractBashCommands } from '@watchtower/core/ingestion/parsers/bash-utils'
import { estimateTokensFromChars } from '@watchtower/core/ingestion/parsers/token-estimate'
import { catchUnlessScanAborted, isScanAbortedError } from '@watchtower/core/ingestion/reconciliation/scan-control'
import { createHash } from 'crypto'
import * as Effect from 'effect/Effect'
import * as Predicate from 'effect/Predicate'
import * as Result from 'effect/Result'
import * as Schema from 'effect/Schema'
import * as Stream from 'effect/Stream'
import { existsSync } from 'fs'
import { readdir, stat } from 'fs/promises'
import { homedir, platform } from 'os'
import { basename, dirname, join, posix, win32 } from 'path'

import { type AppConfig, resolveAppPaths } from '../config/app-config.js'
import { type AppPaths, overrideFor, platformFor } from '../config/environment.js'
import { fileErrorCode, reportProviderIssue } from '../ingestion/file-errors.js'
import { MAX_SESSION_FILE_BYTES, readSessionFileEffect, readSessionLinesStream } from '../ingestion/fs-utils.js'
import { scanIo } from '../ingestion/scan-io.js'
import { blobToText, type SqliteDatabase } from '../ingestion/sqlite.js'
import { captureScanPricing } from '../pricing/models.js'
import { makeProviderSqlite, type ProviderDatabaseError } from './provider-sqlite.js'
import type { ParsedProviderCall, Provider, ProviderScanContext, SessionParser, SessionSource } from './types.js'

type CopilotParserContext = ProviderScanContext & { readonly pricing: ScanPricing }
const sqliteTextBlobSchema = Schema.Union([Schema.String, Schema.Uint8Array])
const nullableSqliteTextBlobSchema = Schema.NullOr(sqliteTextBlobSchema)
const textOrNullTypeSchema = Schema.Literals(['text', 'null'])

const sqlite = makeProviderSqlite('copilot')
const closeCopilotDatabase = sqlite.closeOwned

function copilotParser(parseStream: NonNullable<SessionParser['parseStream']>): SessionParser {
  return {
    parseStream,
  }
}

const estimateTokens = (text: string) => estimateTokensFromChars(text.length)

// GitHub bills in AI credits: 1e9 nano-AIU = 1 credit = $0.01. The bill covers the whole request, subagents
// included.

const NANO_AIU_PER_CREDIT = 1e9
const AI_CREDIT_USD = 0.01

function nanoAiuToUsd(nanoAiu: number): number {
  return (nanoAiu / NANO_AIU_PER_CREDIT) * AI_CREDIT_USD
}

const modelDisplayNames: Record<string, string> = {
  'gpt-4.1-nano': 'GPT-4.1 Nano',
  'gpt-4.1-mini': 'GPT-4.1 Mini',
  'gpt-4.1': 'GPT-4.1',
  'gpt-4o-mini': 'GPT-4o Mini',
  'gpt-4o': 'GPT-4o',
  'gpt-5-mini': 'GPT-5 Mini',
  'gpt-5': 'GPT-5',
  'claude-sonnet-4-5': 'Sonnet 4.5',
  'claude-sonnet-4': 'Sonnet 4',
  'copilot-openai-auto': 'Copilot (OpenAI auto)',
  'copilot-anthropic-auto': 'Copilot (Anthropic auto)',
}

const toolNameMap: Record<string, string> = {
  // JSONL session-state
  bash: 'Bash',
  skill: 'Skill',
  read_file: 'Read',
  write_file: 'Edit',
  edit_file: 'Edit',
  delete_file: 'Delete',
  github_repo: 'GitHub',
  web_search: 'WebSearch',
  run_in_terminal: 'Shell',
  // JetBrains agent
  insert_edit_into_file: 'Edit',
  create_file: 'Edit',
  get_errors: 'Diagnostics',
  file_search: 'Search',
  grep_search: 'Search',
  semantic_search: 'Search',
  list_dir: 'Search',
  fetch_webpage: 'Web',
  // OTel execute_tool spans
  readFile: 'Read',
  writeFile: 'Edit',
  editFile: 'Edit',
  runCommand: 'Shell',
  runInTerminal: 'Shell',
  findFiles: 'Search',
  grepSearch: 'Search',
  codebaseSearch: 'Search',
  getErrors: 'Diagnostics',
  listCodeUsages: 'Search',
  createFile: 'Edit',
  deleteFile: 'Delete',
  renameOrMoveFile: 'Edit',
  fetchWebpage: 'Web',
}

function normalizeTool(rawTool: string): string {
  const mapped = toolNameMap[rawTool]
  if (mapped) return mapped
  // github-mcp-server-list_issues -> mcp__github_mcp_server__list_issues
  const dashIdx = rawTool.lastIndexOf('-')
  if (dashIdx > 0 && rawTool.includes('_')) {
    const server = rawTool.slice(0, dashIdx).replace(/-/g, '_')
    const tool = rawTool.slice(dashIdx + 1)
    return `mcp__${server}__${tool}`
  }
  return rawTool
}

const modelDisplayEntries = Object.entries(modelDisplayNames).sort((a, b) => b[0].length - a[0].length)

const BASH_TOOL_NAMES = new Set(['bash', 'run_in_terminal', 'runInTerminal', 'runCommand'])

type CopilotJsonlEvent = {
  readonly type: string
  readonly timestamp: unknown
  readonly data: Record<string, unknown>
}

type CopilotJsonlToolFacts = {
  tools: string[]
  skills: string[]
  bashCommands: string[]
  openaiToolIds: number
  anthropicToolIds: number
}

type ChatJournalPathSegment = string | number
type ChatSessionRequest = Record<string, unknown>

const copilotJsonSchema = Schema.fromJsonString(Schema.Unknown)
const copilotRecordSchema = Schema.Record(Schema.String, Schema.Unknown)
const copilotArraySchema = Schema.Array(Schema.Unknown)
const copilotFiniteSchema = Schema.Finite
const decodeCopilotString = Schema.decodeUnknownResult(Schema.String)
const decodeCopilotJson = Schema.decodeUnknownResult(copilotJsonSchema)
const decodeCopilotRecord = Schema.decodeUnknownResult(copilotRecordSchema)
const decodeCopilotArray = Schema.decodeUnknownResult(copilotArraySchema)
const decodeCopilotFinite = Schema.decodeUnknownResult(copilotFiniteSchema)

// Attributes are stored either as a JSON blob or as separate columns.

interface SpanAttributes {
  'gen_ai.operation.name'?: string
  'gen_ai.response.model'?: string
  'gen_ai.request.model'?: string
  'gen_ai.usage.input_tokens'?: number
  'gen_ai.usage.output_tokens'?: number
  'gen_ai.usage.cache_read.input_tokens'?: number
  'gen_ai.usage.cache_creation.input_tokens'?: number
  'gen_ai.conversation.id'?: string
  'gen_ai.agent.name'?: string
  'gen_ai.tool.name'?: string
  'gen_ai.tool.call.arguments'?: string
  'copilot_chat.parent_chat_session_id'?: string
  'github.copilot.chat.turn.id'?: string
  [key: string]: unknown
}

const otelConversationRowSchema = Schema.Struct({
  conversation_id: sqliteTextBlobSchema,
  conversation_id_type: Schema.Literal('text'),
  project: sqliteTextBlobSchema,
  project_type: Schema.Literal('text'),
  min_start: Schema.Finite,
})
const otelSpanIdRowSchema = Schema.Struct({
  span_id: sqliteTextBlobSchema,
  span_id_type: Schema.Literal('text'),
  trace_id: sqliteTextBlobSchema,
  trace_id_type: Schema.Literal('text'),
})
const otelTraceSpanRowSchema = Schema.Struct({
  span_id: sqliteTextBlobSchema,
  span_id_type: Schema.Literal('text'),
  trace_id: sqliteTextBlobSchema,
  trace_id_type: Schema.Literal('text'),
  operation_name: nullableSqliteTextBlobSchema,
  operation_name_type: textOrNullTypeSchema,
  start_time_ms: Schema.Finite,
  response_model: nullableSqliteTextBlobSchema,
  response_model_type: textOrNullTypeSchema,
})
const spanAttributeRowSchema = Schema.Struct({
  key: sqliteTextBlobSchema,
  key_type: Schema.Literal('text'),
  value: Schema.Union([Schema.Null, Schema.Number, sqliteTextBlobSchema]),
  value_type: Schema.Literals(['null', 'integer', 'real', 'text', 'blob']),
})
const otelCallUsageSchema = Schema.Struct({
  model: Schema.String,
  inputTokens: Schema.Finite,
  outputTokens: Schema.Finite,
  cacheReadTokens: Schema.Finite,
  cacheCreationTokens: Schema.Finite,
})
const decodeOtelConversationRow = Schema.decodeUnknownResult(otelConversationRowSchema)
const decodeOtelSpanIdRow = Schema.decodeUnknownResult(otelSpanIdRowSchema)
const decodeOtelTraceSpanRow = Schema.decodeUnknownResult(otelTraceSpanRowSchema)
const decodeSpanAttributeRow = Schema.decodeUnknownResult(spanAttributeRowSchema)
const decodeOtelCallUsage = Schema.decodeUnknownResult(otelCallUsageSchema)

// One row is one API request. `input_tokens` includes cache reads and writes. Every column is nullable; NULL counts
// as 0.

const sessionStoreUsageRowSchema = Schema.Struct({
  id: Schema.Finite,
  session_id: nullableSqliteTextBlobSchema,
  session_id_type: Schema.optional(textOrNullTypeSchema),
  model: nullableSqliteTextBlobSchema,
  model_type: Schema.optional(textOrNullTypeSchema),
  input_tokens: Schema.NullOr(Schema.Finite),
  output_tokens: Schema.NullOr(Schema.Finite),
  cache_read_tokens: Schema.NullOr(Schema.Finite),
  cache_write_tokens: Schema.NullOr(Schema.Finite),
  reasoning_tokens: Schema.NullOr(Schema.Finite),
  initiator: nullableSqliteTextBlobSchema,
  initiator_type: Schema.optional(textOrNullTypeSchema),
  created_at: nullableSqliteTextBlobSchema,
  created_at_type: Schema.optional(textOrNullTypeSchema),
  cwd: nullableSqliteTextBlobSchema,
  cwd_type: Schema.optional(textOrNullTypeSchema),
  repository: nullableSqliteTextBlobSchema,
  repository_type: Schema.optional(textOrNullTypeSchema),
  // Only newer CLIs write it; without it the row is priced from its tokens.
  total_nano_aiu: Schema.optional(Schema.NullOr(Schema.Finite)),
})
type SessionStoreUsageRow = Schema.Schema.Type<typeof sessionStoreUsageRowSchema>
const decodeSessionStoreUsageRow = Schema.decodeUnknownResult(sessionStoreUsageRowSchema)

export function getCopilotSessionStateDir(override: string | undefined, paths: AppPaths): string {
  return (
    override ??
    overrideFor(paths, 'WATCHTOWER_COPILOT_SESSION_STATE_DIR') ??
    join(homedir(), '.copilot', 'session-state')
  )
}

/** The only per-request input and cache split for CLI sessions. Null on machines that never ran the Copilot CLI. */
export function getCopilotSessionStoreDbPath(sessionStateDir: string | undefined, paths: AppPaths): string | null {
  const candidate = getCopilotSessionStoreDbCandidate(sessionStateDir, paths)
  return existsSync(candidate) ? candidate : null
}

function getCopilotSessionStoreDbCandidate(sessionStateDir: string | undefined, paths: AppPaths): string {
  const override = overrideFor(paths, 'WATCHTOWER_COPILOT_SESSION_STORE_DB')
  // The store sits beside `session-state/`, so that override moves both.
  const candidate = override
    ? join(override, 'session-store.db')
    : join(dirname(getCopilotSessionStateDir(sessionStateDir, paths)), 'session-store.db')
  return candidate
}

export function getAgentTracesDbPath(paths: AppPaths): string | null {
  return getAgentTracesDbCandidates(paths).find(candidate => existsSync(candidate)) ?? null
}

function getAgentTracesDbCandidates(paths: AppPaths): string[] {
  const envOverride = overrideFor(paths, 'WATCHTOWER_COPILOT_OTEL_DB')
  if (envOverride) {
    return [envOverride]
  }

  const home = homedir()
  const candidates: string[] = []

  const p = platform()
  if (p === 'darwin') {
    candidates.push(
      join(
        home,
        'Library',
        'Application Support',
        'Code',
        'User',
        'globalStorage',
        'github.copilot-chat',
        'agent-traces.db',
      ),
      join(
        home,
        'Library',
        'Application Support',
        'Code - Insiders',
        'User',
        'globalStorage',
        'github.copilot-chat',
        'agent-traces.db',
      ),
      join(
        home,
        'Library',
        'Application Support',
        'VSCodium',
        'User',
        'globalStorage',
        'github.copilot-chat',
        'agent-traces.db',
      ),
    )
  } else if (p === 'linux') {
    candidates.push(
      join(home, '.config', 'Code', 'User', 'globalStorage', 'github.copilot-chat', 'agent-traces.db'),
      join(home, '.config', 'Code - Insiders', 'User', 'globalStorage', 'github.copilot-chat', 'agent-traces.db'),
      join(home, '.config', 'VSCodium', 'User', 'globalStorage', 'github.copilot-chat', 'agent-traces.db'),
    )
  } else if (p === 'win32') {
    const appdata = platformFor(paths).appData ?? join(home, 'AppData', 'Roaming')
    candidates.push(
      join(appdata, 'Code', 'User', 'globalStorage', 'github.copilot-chat', 'agent-traces.db'),
      join(appdata, 'Code - Insiders', 'User', 'globalStorage', 'github.copilot-chat', 'agent-traces.db'),
      join(appdata, 'VSCodium', 'User', 'globalStorage', 'github.copilot-chat', 'agent-traces.db'),
    )
  }

  return candidates
}

/**
 * Same rules as the plugin's own `getXdgConfigPath`: an absolute $XDG_CONFIG_HOME, else ~/.config, or AppData\Local
 * on Windows. Each IDE has its own folder below.
 */
export function getJetBrainsCopilotRoot(override: string | undefined, paths: AppPaths): string {
  const envOverride = override ?? overrideFor(paths, 'WATCHTOWER_COPILOT_JETBRAINS_DIR')
  if (envOverride) return envOverride

  const { xdgConfigHome: xdg, localAppData } = platformFor(paths)
  // An empty or relative XDG_CONFIG_HOME falls through to the platform default.
  if (xdg && (posix.isAbsolute(xdg) || win32.isAbsolute(xdg))) {
    return join(xdg, 'github-copilot')
  }

  if (platform() === 'win32') {
    const local = localAppData ?? join(homedir(), 'AppData', 'Local')
    return join(local, 'github-copilot')
  }

  return join(homedir(), '.config', 'github-copilot')
}

function parseCwd(yaml: string): string | null {
  const match = yaml.match(/^cwd:\s*(.+)$/m)
  if (!match?.[1]) return null
  let raw = match[1].trim()
  raw = raw.replace(/\s*#.*$/, '')
  raw = raw.replace(/^['"]|['"]$/g, '').trim()
  return raw || null
}

/** Current VS Code stores attributes as key-value rows, not as a JSON blob. */
const loadSpanAttributesFromTable = Effect.fnUntraced(function* (
  db: SqliteDatabase,
  spanId: string,
  onUnparsedCall?: Effect.Effect<void>,
): Effect.fn.Return<SpanAttributes, ProviderDatabaseError | Error> {
  const rows = yield* sqlite.query(
    db,
    `SELECT
           CASE WHEN typeof(key) = 'text' THEN CAST(key AS BLOB) ELSE NULL END AS key,
           typeof(key) AS key_type,
           CASE WHEN typeof(value) = 'text' THEN CAST(value AS BLOB) ELSE value END AS value,
           typeof(value) AS value_type
         FROM span_attributes WHERE span_id = ?`,
    [spanId],
  )
  const attrs: SpanAttributes = {}
  for (const candidate of rows) {
    const decoded = decodeSpanAttributeRow(candidate)
    if (Result.isFailure(decoded)) {
      if (onUnparsedCall) yield* onUnparsedCall
      continue
    }
    const { key: encodedKey, value, value_type: valueType } = decoded.success
    const key = blobToText(encodedKey)
    if (!key || value === null) continue
    const rawValue = valueType === 'text' || valueType === 'blob' ? blobToText(value as Uint8Array | string) : value
    if (rawValue !== '') {
      if (
        typeof rawValue === 'string' &&
        (key === 'gen_ai.response.model' || key === 'gen_ai.request.model') &&
        !rawValue.trim()
      ) {
        attrs[key as keyof SpanAttributes] = rawValue
        continue
      }
      const numValue = Number(rawValue)
      attrs[key as keyof SpanAttributes] = Number.isNaN(numValue) ? rawValue : numValue
    }
  }
  return attrs
})

/** OTel specifies nanoseconds, but some implementations write milliseconds. */
function epochToISO(epoch: number): string {
  // new Date(NaN).toISOString() throws; the 1970 fallback keeps a bad row out of period totals.
  if (!Number.isFinite(epoch) || epoch <= 0) return new Date(0).toISOString()
  const ms = epoch > 1e15 ? Math.floor(epoch / 1e6) : epoch > 1e12 ? epoch : epoch * 1000
  return new Date(ms).toISOString()
}

function timestampToISO(raw: unknown): string {
  if (typeof raw === 'number' && Number.isFinite(raw) && raw > 0) {
    return epochToISO(raw)
  }
  if (typeof raw !== 'string') return ''
  const trimmed = raw.trim()
  if (!trimmed) return ''
  if (/^\d+(\.\d+)?$/.test(trimmed)) {
    return epochToISO(Number(trimmed))
  }
  const parsed = Date.parse(trimmed)
  return Number.isNaN(parsed) ? '' : new Date(parsed).toISOString()
}

function isReplayContainer(value: unknown): value is object {
  return Predicate.isObject(value) || Array.isArray(value)
}

function createReplayObject(): Record<string, unknown> {
  return Object.create(null) as Record<string, unknown>
}

const FORBIDDEN_CHAT_JOURNAL_KEYS = new Set(['__proto__', 'prototype', 'constructor'])
const chatJournalPathSchema = Schema.Array(
  Schema.Union([
    Schema.String.check(
      Schema.makeFilter(segment =>
        FORBIDDEN_CHAT_JOURNAL_KEYS.has(segment) ? 'reserved journal path segment' : undefined,
      ),
    ),
    Schema.Int.check(Schema.isGreaterThanOrEqualTo(0)),
  ]),
)
const decodeChatJournalPath = Schema.decodeUnknownResult(chatJournalPathSchema)

function parseChatJournalPath(
  rawPath: unknown,
  fallback?: readonly ChatJournalPathSegment[],
): ChatJournalPathSegment[] | null {
  const value = rawPath === undefined ? fallback : rawPath
  const decodedPath = decodeChatJournalPath(value)
  if (Result.isFailure(decodedPath)) return null
  return [...decodedPath.success]
}

function getReplayValue(container: object, segment: ChatJournalPathSegment): unknown {
  return (container as Record<string, unknown>)[String(segment)]
}

function setReplayValue(container: object, segment: ChatJournalPathSegment, value: unknown): void {
  ;(container as Record<string, unknown>)[String(segment)] = value
}

function createContainerForNext(segment: ChatJournalPathSegment): unknown[] | Record<string, unknown> {
  return typeof segment === 'number' ? [] : createReplayObject()
}

function ensureReplayParent(root: object, path: ChatJournalPathSegment[]): object | null {
  let current: object = root
  for (let i = 0; i < path.length - 1; i++) {
    const segment = path[i]!
    const nextSegment = path[i + 1]!
    const child = getReplayValue(current, segment)
    if (!isReplayContainer(child)) {
      const created = createContainerForNext(nextSegment)
      setReplayValue(current, segment, created)
      current = created
      continue
    }
    current = child
  }
  return current
}

function applyChatJournalSet(root: unknown, path: ChatJournalPathSegment[], value: unknown): unknown {
  if (path.length === 0) return value

  const workingRoot = isReplayContainer(root) ? root : createReplayObject()
  const parent = ensureReplayParent(workingRoot, path)
  if (!parent) return workingRoot
  setReplayValue(parent, path[path.length - 1]!, value)
  return workingRoot
}

function applyChatJournalAppend(root: unknown, path: ChatJournalPathSegment[], items: readonly unknown[]): unknown {
  const workingRoot = isReplayContainer(root) ? root : createReplayObject()

  if (path.length === 0) {
    if (Array.isArray(workingRoot)) {
      for (const item of items) workingRoot.push(item)
    }
    return workingRoot
  }

  const parent = ensureReplayParent(workingRoot, path)
  if (!parent) return workingRoot

  const last = path[path.length - 1]!
  const target = getReplayValue(parent, last)
  const targetArray: unknown[] = Array.isArray(target) ? target : []
  if (target !== targetArray) {
    setReplayValue(parent, last, targetArray)
  }
  for (const item of items) targetArray.push(item)
  return workingRoot
}

function replayChatSessionJournalLine(root: unknown, line: string): unknown {
  const decodedJson = decodeCopilotJson(line)
  if (Result.isFailure(decodedJson)) return root
  const decodedEntry = decodeCopilotRecord(decodedJson.success)
  if (Result.isFailure(decodedEntry)) return root
  const entry = decodedEntry.success
  const kind = entry['kind']
  if (kind === 0) {
    return entry['v']
  }

  if (kind === 1) {
    const path = parseChatJournalPath(entry['k'])
    if (!path) return root
    return applyChatJournalSet(root, path, entry['v'])
  }

  if (kind === 2) {
    const hasPath = Object.prototype.hasOwnProperty.call(entry, 'k')
    const path = parseChatJournalPath(hasPath ? entry['k'] : undefined, ['requests'])
    const decodedItems = decodeCopilotArray(entry['v'])
    const items = Result.isSuccess(decodedItems) ? decodedItems.success : []
    if (!path) return root
    return applyChatJournalAppend(root, path, items)
  }
  return root
}

function numberOrZero(raw: unknown): number {
  return typeof raw === 'number' && Number.isFinite(raw) && raw > 0 ? raw : 0
}

function readString(raw: unknown): string {
  return typeof raw === 'string' ? raw : ''
}

/**
 * `inputTokens` includes cached tokens from the Copilot engine but not from the Claude SDK. An input below the
 * cached count can only be the latter.
 */
function chatSessionModelTotals(
  raw: unknown,
): { inputTokens: number; cacheReadTokens: number; outputTokens: number } | undefined {
  const entries = decodeCopilotArray(raw)
  if (Result.isFailure(entries)) return undefined
  let input = 0
  let cached = 0
  let output = 0
  let found = false
  for (const candidate of entries.success) {
    const decoded = decodeCopilotRecord(candidate)
    if (Result.isFailure(decoded)) continue
    found = true
    input += numberOrZero(decoded.success['inputTokens'])
    cached += numberOrZero(decoded.success['cachedTokens'])
    output += numberOrZero(decoded.success['outputTokens'])
  }
  if (!found) return undefined
  return { inputTokens: input >= cached ? input - cached : input, cacheReadTokens: cached, outputTokens: output }
}

/** `copilotCredits` as nano-AIU, the unit the pricing helper takes. */
function chatSessionNanoAiu(raw: unknown): number | undefined {
  return typeof raw === 'number' && Number.isFinite(raw) && raw >= 0 ? Math.round(raw * NANO_AIU_PER_CREDIT) : undefined
}

function concreteChatSessionModel(raw: unknown): string | undefined {
  if (typeof raw !== 'string') return undefined
  const model = raw.replace(/^(?:copilot|github\.copilot-chat)\//, '').trim()
  return model && !['auto', 'copilot-auto', 'unknown'].includes(model) ? model : undefined
}

function modelHintFromToolCallId(raw: unknown): string | undefined {
  if (typeof raw !== 'string') return undefined
  if (raw.startsWith('call_')) return 'copilot-openai-auto'
  if (/^(?:tooluse_|toolu_)/.test(raw)) return 'copilot-anthropic-auto'
  return undefined
}

function inferChatSessionModel(session: Record<string, unknown>, requests: readonly unknown[]): string | undefined {
  for (const rawRequest of requests) {
    const request = decodeCopilotRecord(rawRequest)
    if (Result.isSuccess(request)) {
      const model = concreteChatSessionModel(request.success['modelId'])
      if (model) return model
    }
  }

  const selectedModels: unknown[] = []
  const inputState = decodeCopilotRecord(session['inputState'])
  if (Result.isSuccess(inputState)) {
    const selectedModel = decodeCopilotRecord(inputState.success['selectedModel'])
    if (Result.isSuccess(selectedModel)) {
      const metadata = decodeCopilotRecord(selectedModel.success['metadata'])
      if (Result.isSuccess(metadata)) selectedModels.push(metadata.success['version'], metadata.success['family'])
      selectedModels.push(selectedModel.success['identifier'])
    }
  }
  for (const candidate of selectedModels) {
    const model = concreteChatSessionModel(candidate)
    if (model) return model
  }

  for (const rawRequest of requests) {
    const request = decodeCopilotRecord(rawRequest)
    if (Result.isFailure(request)) continue
    const result = decodeCopilotRecord(request.success['result'])
    if (Result.isFailure(result)) continue
    const metadata = decodeCopilotRecord(result.success['metadata'])
    const rounds = Result.isSuccess(metadata)
      ? decodeCopilotArray(metadata.success['toolCallRounds'] ?? result.success['toolCallRounds'])
      : decodeCopilotArray(result.success['toolCallRounds'])
    if (Result.isSuccess(rounds)) {
      for (const rawRound of rounds.success) {
        const round = decodeCopilotRecord(rawRound)
        if (Result.isFailure(round)) continue
        const toolCalls = decodeCopilotArray(round.success['toolCalls'])
        if (Result.isFailure(toolCalls)) continue
        for (const rawToolCall of toolCalls.success) {
          const toolCall = decodeCopilotRecord(rawToolCall)
          if (Result.isFailure(toolCall)) continue
          const model = modelHintFromToolCallId(toolCall.success['id'])
          if (model) return model
        }
      }
    }

    const responses = decodeCopilotArray(request.success['response'])
    if (Result.isSuccess(responses)) {
      for (const rawResponse of responses.success) {
        const response = decodeCopilotRecord(rawResponse)
        if (Result.isFailure(response)) continue
        const model = modelHintFromToolCallId(response.success['toolCallId'])
        if (model) return model
      }
    }
  }

  return undefined
}

function modelFromChatSessionRequest(
  req: ChatSessionRequest,
  metadata: Record<string, unknown>,
  inferredSessionModel: string | undefined,
): string {
  const result = decodeCopilotRecord(req['result'])
  const resultRecord = Result.isSuccess(result) ? result.success : createReplayObject()
  const candidates: unknown[] = [
    metadata['resolvedModel'],
    metadata['model'],
    resultRecord['resolvedModel'],
    resultRecord['model'],
  ]

  const response = decodeCopilotArray(req['response'])
  if (Result.isSuccess(response)) {
    for (const rawPart of response.success) {
      const part = decodeCopilotRecord(rawPart)
      if (Result.isFailure(part) || part.success['kind'] !== 'autoModeResolution') continue
      candidates.push(part.success['resolvedModel'], part.success['model'], part.success['modelId'])
    }
  }

  candidates.push(req['modelId'], inferredSessionModel)
  for (const candidate of candidates) {
    const model = concreteChatSessionModel(candidate)
    if (model) return model
  }
  return 'unknown'
}

function extractChatSessionUserMessage(rawReq: Record<string, unknown>): string {
  const message = rawReq['message']
  const decodedMessage = decodeCopilotRecord(message)
  if (Result.isFailure(decodedMessage)) return ''

  const direct = decodedMessage.success['text']
  if (typeof direct === 'string' && direct.trim()) return direct

  const decodedParts = decodeCopilotArray(decodedMessage.success['parts'])
  if (Result.isSuccess(decodedParts)) {
    const chunks: string[] = []
    for (const part of decodedParts.success) {
      const decodedPart = decodeCopilotRecord(part)
      if (Result.isFailure(decodedPart)) continue
      const text = decodedPart.success['text']
      if (typeof text === 'string' && text.trim()) chunks.push(text)
    }
    if (chunks.length > 0) return chunks.join('')
  }

  return ''
}

function extractChatSessionTools(metadata: Record<string, unknown>): string[] {
  const rounds = metadata['toolCallRounds']
  const decodedRounds = decodeCopilotArray(rounds)
  if (Result.isFailure(decodedRounds)) return []

  const names = new Set<string>()
  const addName = (raw: unknown): void => {
    if (typeof raw === 'string' && raw.trim()) names.add(normalizeTool(raw))
  }
  const addFromRecord = (record: Record<string, unknown>): void => {
    addName(record['toolName'])
    addName(record['name'])
    addName(record['tool'])
  }

  for (const rawRound of decodedRounds.success) {
    const decodedRound = decodeCopilotRecord(rawRound)
    if (Result.isFailure(decodedRound)) continue
    const round = decodedRound.success
    addFromRecord(round)

    for (const key of ['tools', 'toolCalls', 'toolRequests']) {
      const decodedEntries = decodeCopilotArray(round[key])
      if (Result.isFailure(decodedEntries)) continue
      for (const entry of decodedEntries.success) {
        if (typeof entry === 'string') {
          addName(entry)
        } else {
          const decodedEntry = decodeCopilotRecord(entry)
          if (Result.isSuccess(decodedEntry)) addFromRecord(decodedEntry.success)
        }
      }
    }
  }

  return [...names]
}

function parseToolCommand(raw: unknown): string | null {
  if (typeof raw !== 'string' || !raw.trim()) return null
  try {
    const parsed = JSON.parse(raw) as Record<string, unknown>
    const command = parsed['command']
    return typeof command === 'string' ? command : null
  } catch {
    return null
  }
}

// They lead a statement but are not commands.
const OTEL_SHELL_KEYWORDS = new Set([
  'if',
  'then',
  'else',
  'elif',
  'fi',
  'for',
  'while',
  'until',
  'do',
  'done',
  'case',
  'esac',
  'select',
  'function',
  'in',
  'time',
  'coproc',
])

/**
 * OTel records the whole script, while the shared helper expects one command line. Newlines become `;` and
 * control-flow keywords are dropped here, so other providers are not affected.
 */
function extractOtelBashCommands(command: string): string[] {
  const normalized = command.replace(/\r?\n/g, '; ')
  return extractBashCommands(normalized).filter(c => !OTEL_SHELL_KEYWORDS.has(c))
}

function decodeCopilotJsonlEvent(line: string): CopilotJsonlEvent | undefined {
  const decodedJson = decodeCopilotJson(line)
  if (Result.isFailure(decodedJson)) return undefined
  const decodedEvent = decodeCopilotRecord(decodedJson.success)
  if (Result.isFailure(decodedEvent)) return undefined
  const event = decodedEvent.success
  const decodedType = decodeCopilotString(event['type'])
  if (Result.isFailure(decodedType)) return undefined
  const decodedData = decodeCopilotRecord(event['data'])
  const sourceData = Result.isSuccess(decodedData) ? decodedData.success : createReplayObject()
  const type = decodedType.success
  let fields: readonly string[]
  switch (type) {
    case 'session.start':
      fields = ['selectedModel']
      break
    case 'session.model_change':
      fields = ['newModel']
      break
    case 'user.message':
      fields = ['content']
      break
    case 'subagent.selected':
      fields = ['agentName']
      break
    case 'assistant.message':
      fields = ['messageId', 'model', 'outputTokens', 'toolRequests']
      break
    case 'session.shutdown':
      fields = ['modelMetrics', 'sessionStartTime']
      break
    default:
      fields = []
  }
  const data = Object.fromEntries(fields.flatMap(key => (key in sourceData ? [[key, sourceData[key]]] : [])))
  return { type, timestamp: event['timestamp'], data }
}

function extractCopilotJsonlToolFacts(rawRequests: unknown): CopilotJsonlToolFacts {
  const requests = decodeCopilotArray(rawRequests)
  if (Result.isFailure(requests)) {
    return { tools: [], skills: [], bashCommands: [], openaiToolIds: 0, anthropicToolIds: 0 }
  }

  const facts: CopilotJsonlToolFacts = {
    tools: [],
    skills: [],
    bashCommands: [],
    openaiToolIds: 0,
    anthropicToolIds: 0,
  }
  for (const rawRequest of requests.success) {
    const decodedRequest = decodeCopilotRecord(rawRequest)
    if (Result.isFailure(decodedRequest)) continue
    const request = decodedRequest.success
    const toolCallId = decodeCopilotString(request['toolCallId'])
    if (Result.isSuccess(toolCallId)) {
      if (toolCallId.success.startsWith('call_')) facts.openaiToolIds++
      else if (/^tooluse_|^toolu_/.test(toolCallId.success)) facts.anthropicToolIds++
    }

    const nameResult = decodeCopilotString(request['name'] ?? request['toolName'])
    const name = Result.isSuccess(nameResult) ? nameResult.success : ''
    if (name) facts.tools.push(normalizeTool(name))

    const argumentsResult = decodeCopilotRecord(request['arguments'])
    if (Result.isFailure(argumentsResult)) continue
    if (name === 'skill') {
      const skillResult = decodeCopilotString(argumentsResult.success['skill'])
      if (Result.isSuccess(skillResult) && skillResult.success.trim()) {
        facts.skills.push(skillResult.success.trim())
      }
    }
    if (BASH_TOOL_NAMES.has(name)) {
      const commandResult = decodeCopilotString(argumentsResult.success['command'])
      if (Result.isSuccess(commandResult)) facts.bashCommands.push(...extractBashCommands(commandResult.success))
    }
  }
  return facts
}

/** Tool call ids reveal the vendor: `call_*` is OpenAI, `tooluse_*` and `toolu_*` are Anthropic. */
function inferTranscriptModel(openaiCount: number, anthropicCount: number): string {
  if (openaiCount === 0 && anthropicCount === 0) return ''
  return openaiCount >= anthropicCount ? 'copilot-openai-auto' : 'copilot-anthropic-auto'
}

/**
 * @param storeRows rows already described by the session store, keyed `${sessionId}\n${model}`, to subtract from
 * the shutdown rollups.
 * @param localSessionIds sessions with a local `events.jsonl`; only their store rows have output withheld.
 * @param agentHostUsageSessions filled with sessions that have billed usage, so the chat-session parser leaves them
 * out.
 */
function createJsonlParser(
  source: SessionSource,
  seenKeys: Set<string>,
  storeRows: ReadonlyMap<string, readonly StoreRowUsage[]>,
  localSessionIds: ReadonlySet<string>,
  agentHostUsageSessions: Set<string>,
  context: CopilotParserContext,
): SessionParser {
  const sessionId = basename(dirname(source.path))
  const isTranscript = (source as JsonlSessionSource).sessionKind === 'transcript'
  const workingDirectory = source.workingDirectory
  const shutdownKey = (model: string, legIndex: number) =>
    'copilot:' + sessionId + ':shutdown:' + model + ':' + String(legIndex)
  // Keyed by instant, not position: a journal found later can add an earlier leg, and a shifted index would rename
  // a cached key.
  const residualKey = (model: string, leg: ShutdownLeg) =>
    'copilot:' + sessionId + ':shutdown-residual:' + model + ':' + (leg.timestamp || String(leg.legIndex))

  type RollupCall = {
    model: string
    inputTokens: number
    outputTokens: number
    cacheReadTokens: number
    cacheWriteTokens: number
    reasoningTokens: number
    // GitHub's bill for the whole leg. A residual cannot use it: nothing says which share it represents.
    nanoAiu: number | undefined
    timestamp: string
    deduplicationKey: string
  }
  type ShutdownLeg = {
    model: string
    legIndex: number
    inputTokens: number
    outputTokens: number
    cacheReadTokens: number
    cacheWriteTokens: number
    reasoningTokens: number
    nanoAiu: number | undefined
    timestamp: string
    timestampMs: number
    // The CLI resets its rollup counters at a successful compaction, so the leg covers only later requests.
    // -Infinity when there was none.
    compactedAtMs: number
  }
  type CumulativeUsage = {
    inputTokens: number
    outputTokens: number
    cacheReadTokens: number
    cacheWriteTokens: number
    reasoningTokens: number
    nanoAiu: number
  }
  /** Output of a store row, served because the journal recorded none. */
  type StoreOutputCandidate = {
    kind: 'store-output'
    deduplicationKey: string
    model: string
    outputTokens: number
    timestamp: string
  }
  type AssistantCandidate = {
    kind: 'assistant'
    deduplicationKey: string
    model: string | undefined
    modelInvalid: boolean
    transcriptFallback: boolean
    outputTokens: number
    tokensInvalid: boolean
    tools: string[]
    bashCommands: string[]
    skills: string[]
    subagentType: string | undefined
    subagentInvalid: boolean
    timestamp: string
    timestampInvalid: boolean
    userMessage: string
    userMessageInvalid: boolean
    userMessageVersion: number
  }
  type Candidate =
    | AssistantCandidate
    | { kind: 'invalid-rollup'; deduplicationKey: string }
    | { kind: 'rollup'; value: RollupCall }
    | StoreOutputCandidate
  type FoldState = {
    model: string | undefined
    modelInvalid: boolean
    pendingUserMessage: string
    pendingUserMessageInvalid: boolean
    userMessageVersion: number
    currentSubagentType: string | undefined
    currentSubagentInvalid: boolean
    lastEventTimestamp: string
    openaiToolIds: number
    anthropicToolIds: number
    candidates: Candidate[]
    // In file order. Counters are cumulative, so each leg is served as a delta under its own key.
    legs: ShutdownLeg[]
    legCounts: Map<string, number>
    prevShutdown: Map<string, CumulativeUsage>
    // Models with an unusable counter: no later leg is served either, because a delta of a broken cumulative series
    // is wrong.
    invalidRollups: Set<string>
    modelOrder: string[]
    // Reset at every shutdown: a rollup covers one leg.
    legHasPerTurnOutput: boolean
    lastCompactionMs: number
  }

  const parseStream: NonNullable<SessionParser['parseStream']> = onUnparsedCall =>
    Stream.unwrap(
      Effect.gen(function* () {
        const readResult = yield* Effect.result(
          Stream.runFold(
            readSessionLinesStream(source.path, undefined, {
              maxBytes: MAX_SESSION_FILE_BYTES,
              readFailure: 'fail',
            }),
            (): FoldState => ({
              model: undefined,
              modelInvalid: false,
              pendingUserMessage: '',
              pendingUserMessageInvalid: false,
              userMessageVersion: 0,
              currentSubagentType: undefined,
              currentSubagentInvalid: false,
              lastEventTimestamp: '',
              openaiToolIds: 0,
              anthropicToolIds: 0,
              candidates: [],
              legs: [],
              legCounts: new Map(),
              prevShutdown: new Map(),
              invalidRollups: new Set(),
              modelOrder: [],
              legHasPerTurnOutput: false,
              lastCompactionMs: Number.NEGATIVE_INFINITY,
            }),
            (state, rawLine) => {
              const line = typeof rawLine === 'string' ? rawLine : rawLine.toString('utf8')
              if (!line.trim()) return state
              const event = decodeCopilotJsonlEvent(line)
              if (event) foldEvent(event, state)
              return state
            },
          ),
        )
        if (Result.isFailure(readResult)) return Stream.empty

        const state = readResult.success
        const transcriptModel = isTranscript ? inferTranscriptModel(state.openaiToolIds, state.anthropicToolIds) : ''
        if (isTranscript && !transcriptModel) return Stream.empty
        appendStoreOutputCandidates(state)
        appendRollupCandidates(state)

        let emittedUserMessageVersion = 0
        return Stream.fromIterable(state.candidates).pipe(
          Stream.mapEffect(candidate =>
            Effect.gen(function* () {
              const deduplicationKey =
                candidate.kind === 'rollup' ? candidate.value.deduplicationKey : candidate.deduplicationKey
              if (seenKeys.has(deduplicationKey)) return Result.fail(undefined)
              seenKeys.add(deduplicationKey)

              const hasNewUserMessage =
                candidate.kind === 'assistant' && candidate.userMessageVersion > emittedUserMessageVersion
              if (hasNewUserMessage) emittedUserMessageVersion = candidate.userMessageVersion

              if (candidate.kind === 'invalid-rollup') {
                if (onUnparsedCall) yield* onUnparsedCall
                return Result.fail(undefined)
              }
              if (candidate.kind === 'store-output') {
                if (candidate.outputTokens <= 0) return Result.fail(undefined)
                const costUSD = yield* Effect.try({
                  try: () => context.pricing.calculateCost(candidate.model, 0, candidate.outputTokens, 0, 0, 0),
                  catch: cause => (cause instanceof Error ? cause : new Error(String(cause), { cause })),
                })
                agentHostUsageSessions.add(sessionId)
                const call: ParsedProviderCall = {
                  provider: 'copilot' as const,
                  sessionId,
                  model: candidate.model,
                  inputTokens: 0,
                  outputTokens: candidate.outputTokens,
                  cacheCreationInputTokens: 0,
                  cacheReadInputTokens: 0,
                  cachedInputTokens: 0,
                  reasoningTokens: 0,
                  webSearchRequests: 0,
                  costUSD,
                  costIsEstimated: false,
                  tools: [],
                  bashCommands: [],
                  timestamp: candidate.timestamp,
                  speed: 'standard' as const,
                  deduplicationKey,
                  userMessage: '',
                  ...(workingDirectory ? { projectPath: workingDirectory, workingDirectory } : {}),
                }
                return Result.succeed(call)
              }
              if (candidate.kind === 'assistant') {
                if (
                  candidate.modelInvalid ||
                  candidate.tokensInvalid ||
                  candidate.timestampInvalid ||
                  candidate.subagentInvalid ||
                  (hasNewUserMessage && candidate.userMessageInvalid)
                ) {
                  if (onUnparsedCall) yield* onUnparsedCall
                  return Result.fail(undefined)
                }
                const model = candidate.model ?? (candidate.transcriptFallback ? transcriptModel : '')
                if (!model) return Result.fail(undefined)
                const costUSD = context.pricing.calculateCost(model, 0, candidate.outputTokens, 0, 0, 0)
                if (candidate.outputTokens > 0) agentHostUsageSessions.add(sessionId)
                const userMessage = hasNewUserMessage ? candidate.userMessage : ''
                const call: ParsedProviderCall = {
                  provider: 'copilot' as const,
                  sessionId,
                  model,
                  inputTokens: 0,
                  outputTokens: candidate.outputTokens,
                  cacheCreationInputTokens: 0,
                  cacheReadInputTokens: 0,
                  cachedInputTokens: 0,
                  reasoningTokens: 0,
                  webSearchRequests: 0,
                  costUSD,
                  tools: candidate.tools,
                  bashCommands: candidate.bashCommands,
                  skills: candidate.skills.length > 0 ? candidate.skills : undefined,
                  subagentTypes: candidate.subagentType ? [candidate.subagentType] : undefined,
                  timestamp: candidate.timestamp,
                  speed: 'standard' as const,
                  deduplicationKey,
                  userMessage,
                  ...(workingDirectory ? { projectPath: workingDirectory, workingDirectory } : {}),
                }
                return Result.succeed(call)
              }

              const rollup = candidate.value
              // A complete store or a repeated leg leaves nothing to serve.
              if (
                rollup.inputTokens === 0 &&
                rollup.outputTokens === 0 &&
                rollup.cacheReadTokens === 0 &&
                rollup.cacheWriteTokens === 0 &&
                rollup.reasoningTokens === 0 &&
                rollup.nanoAiu === undefined
              )
                return Result.fail(undefined)

              // GitHub's figure is exact. Older CLIs omit it, and the leg is priced from its measured tokens.
              const costUSD =
                rollup.nanoAiu !== undefined
                  ? nanoAiuToUsd(rollup.nanoAiu)
                  : yield* Effect.try({
                      try: () =>
                        context.pricing.calculateCost(
                          rollup.model,
                          rollup.inputTokens,
                          billableOutputTokens('copilot', rollup.outputTokens, rollup.reasoningTokens),
                          rollup.cacheWriteTokens,
                          rollup.cacheReadTokens,
                          0,
                        ),
                      catch: cause => (cause instanceof Error ? cause : new Error(String(cause), { cause })),
                    })
              agentHostUsageSessions.add(sessionId)
              const call: ParsedProviderCall = {
                provider: 'copilot' as const,
                sessionId,
                model: rollup.model,
                inputTokens: rollup.inputTokens,
                outputTokens: rollup.outputTokens,
                cacheCreationInputTokens: rollup.cacheWriteTokens,
                cacheReadInputTokens: rollup.cacheReadTokens,
                cachedInputTokens: 0,
                reasoningTokens: rollup.reasoningTokens,
                webSearchRequests: 0,
                costUSD,
                costIsEstimated: false,
                tools: [],
                bashCommands: [],
                timestamp: rollup.timestamp,
                speed: 'standard' as const,
                deduplicationKey,
                userMessage: '',
                ...(workingDirectory ? { projectPath: workingDirectory, workingDirectory } : {}),
              }
              return Result.succeed(call)
            }),
          ),
          Stream.filterMap(result => result),
        )
      }),
    )

  /**
   * Without store rows a leg is served whole. With rows, only what it claims beyond the rows of its own interval is
   * served, as one residual.
   * The interval starts at the last successful compaction, where the CLI reset its counters: subtracting earlier
   * rows would cancel usage the leg never claimed.
   */
  function appendRollupCandidates(state: FoldState): void {
    for (const model of state.modelOrder) {
      if (state.invalidRollups.has(model)) {
        state.candidates.push({
          kind: 'invalid-rollup',
          deduplicationKey: 'copilot:' + sessionId + ':shutdown:' + model,
        })
        continue
      }
      const modelLegs = state.legs
        .filter(leg => leg.model === model)
        .sort((left, right) => left.timestampMs - right.timestampMs)
      if (modelLegs.length === 0) continue
      const rows = storeRows.get(sessionId + '\n' + model) ?? []
      if (rows.length === 0) {
        for (const leg of modelLegs) state.candidates.push({ kind: 'rollup', value: servedLeg(leg) })
        continue
      }

      // Legs at the same instant have no interval between them: kept apart, the second would bill the same tokens
      // again.
      const coalesced: ShutdownLeg[] = []
      for (const leg of modelLegs) {
        const last = coalesced[coalesced.length - 1]
        if (last && last.timestampMs === leg.timestampMs) {
          last.inputTokens += leg.inputTokens
          last.outputTokens += leg.outputTokens
          last.cacheReadTokens += leg.cacheReadTokens
          last.cacheWriteTokens += leg.cacheWriteTokens
          last.reasoningTokens += leg.reasoningTokens
          last.compactedAtMs = Math.max(last.compactedAtMs, leg.compactedAtMs)
        } else {
          coalesced.push({ ...leg })
        }
      }

      const orderedRows = [...rows].sort((left, right) => left.timestampMs - right.timestampMs)
      let rowIndex = 0
      let previousLegMs = Number.NEGATIVE_INFINITY
      for (const leg of coalesced) {
        const intervalStart = Math.max(previousLegMs, leg.compactedAtMs)
        let coveredInput = 0
        let coveredOutput = 0
        let coveredCacheRead = 0
        let coveredCacheWrite = 0
        let coveredReasoning = 0
        while (rowIndex < orderedRows.length) {
          const row = orderedRows[rowIndex]
          if (!row || row.timestampMs > leg.timestampMs) break
          // A compaction row commits just before the compaction stamp but the rollup still counts it, so it must be
          // subtracted too.
          if (row.timestampMs > intervalStart || (row.isCompaction && row.timestampMs > previousLegMs)) {
            coveredInput += row.inputTokens
            // Subtract only output the row served itself or handed to its own call. If it served none, the leg
            // holds the only copy.
            coveredOutput += row.outputServedByAlias ? row.rawOutputTokens : row.outputTokens
            coveredCacheRead += row.cacheReadTokens
            coveredCacheWrite += row.cacheWriteTokens
            coveredReasoning += row.reasoningTokens
          }
          rowIndex++
        }
        previousLegMs = leg.timestampMs

        const inputTokens = Math.max(0, leg.inputTokens - coveredInput)
        const outputTokens = Math.max(0, leg.outputTokens - coveredOutput)
        const cacheReadTokens = Math.max(0, leg.cacheReadTokens - coveredCacheRead)
        const cacheWriteTokens = Math.max(0, leg.cacheWriteTokens - coveredCacheWrite)
        const reasoningTokens = Math.max(0, leg.reasoningTokens - coveredReasoning)
        if (
          inputTokens === 0 &&
          outputTokens === 0 &&
          cacheReadTokens === 0 &&
          cacheWriteTokens === 0 &&
          reasoningTokens === 0
        )
          continue
        state.candidates.push({
          kind: 'rollup',
          value: {
            model,
            inputTokens,
            outputTokens,
            cacheReadTokens,
            cacheWriteTokens,
            reasoningTokens,
            // GitHub's figure covers the whole leg, not a residual.
            nanoAiu: undefined,
            timestamp: leg.timestamp,
            deduplicationKey: residualKey(model, leg),
          },
        })
      }
    }
  }

  function servedLeg(leg: ShutdownLeg): RollupCall {
    return {
      model: leg.model,
      inputTokens: leg.inputTokens,
      outputTokens: leg.outputTokens,
      cacheReadTokens: leg.cacheReadTokens,
      cacheWriteTokens: leg.cacheWriteTokens,
      reasoningTokens: leg.reasoningTokens,
      nanoAiu: leg.nanoAiu,
      timestamp: leg.timestamp,
      deduplicationKey: shutdownKey(leg.model, leg.legIndex),
    }
  }

  /**
   * A row with a local journal has output 0, because the per-turn call owns it. Some builds (CLI 1.0.8x, the VS
   * Code agent host, a killed ACP host) never write that output, so it is served here as its own call and the
   * rollup subtracts it.
   */
  function appendStoreOutputCandidates(state: FoldState): void {
    if (!localSessionIds.has(sessionId)) return
    const perTurnOutputModels = new Set<string>()
    for (const candidate of state.candidates) {
      if (candidate.kind === 'assistant' && candidate.model && candidate.outputTokens > 0) {
        perTurnOutputModels.add(candidate.model)
      }
    }
    for (const [key, rows] of storeRows) {
      const separator = key.indexOf('\n')
      if (separator < 0 || key.slice(0, separator) !== sessionId) continue
      const model = key.slice(separator + 1)
      if (perTurnOutputModels.has(model)) continue
      for (const row of rows) {
        if (row.outputTokens > 0 || row.rawOutputTokens <= 0) continue
        row.outputServedByAlias = true
        state.candidates.push({
          kind: 'store-output',
          deduplicationKey: 'copilot:' + sessionId + ':store-output:' + row.rowId + ':' + row.contentHash,
          model,
          outputTokens: row.rawOutputTokens,
          timestamp: row.timestamp,
        })
      }
    }
  }

  function foldEvent(event: CopilotJsonlEvent, state: FoldState): void {
    const timestampResult = decodeCopilotString(event.timestamp)
    const timestamp = Result.isSuccess(timestampResult) ? timestampResult.success : ''
    if (timestamp) state.lastEventTimestamp = timestamp
    const data = event.data

    if (event.type === 'session.start') {
      if (!isTranscript) updateModel(data['selectedModel'], state)
      return
    }
    if (event.type === 'session.model_change') {
      updateModel(data['newModel'], state)
      return
    }
    if (event.type === 'subagent.selected') {
      const rawAgent = data['agentName']
      const agent = decodeCopilotString(rawAgent)
      state.currentSubagentType = Result.isSuccess(agent) ? agent.success : undefined
      state.currentSubagentInvalid = Boolean(rawAgent) && Result.isFailure(agent)
      return
    }
    if (event.type === 'user.message') {
      const rawMessage = data['content']
      const message = decodeCopilotString(rawMessage)
      state.pendingUserMessage = Result.isSuccess(message) ? message.success : ''
      state.pendingUserMessageInvalid = rawMessage !== undefined && rawMessage !== null && Result.isFailure(message)
      state.userMessageVersion++
      return
    }
    // Only a successful compaction resets the rollup counters.
    if (event.type === 'session.compaction_complete') {
      const ms = Date.parse(timestamp)
      if (data['success'] === true && Number.isFinite(ms)) state.lastCompactionMs = ms
      return
    }
    if (event.type === 'session.compaction_start') return
    if (event.type === 'session.shutdown') {
      if (!isTranscript) foldShutdown(data, timestamp, state)
      return
    }
    if (event.type !== 'assistant.message') return

    const toolFacts = extractCopilotJsonlToolFacts(data['toolRequests'])
    state.openaiToolIds += toolFacts.openaiToolIds
    state.anthropicToolIds += toolFacts.anthropicToolIds

    let selectedModelInvalid = false
    const rawModel = data['model']
    if (rawModel) {
      const modelResult = decodeCopilotString(rawModel)
      if (Result.isSuccess(modelResult)) updateModel(modelResult.success, state)
      else selectedModelInvalid = true
    }

    const modelInvalid = selectedModelInvalid || state.modelInvalid
    const model = modelInvalid ? undefined : state.model
    const transcriptFallback = isTranscript && !modelInvalid && !model
    if (!model && !modelInvalid && !transcriptFallback) return

    const rawOutput = data['outputTokens']
    const hasOutputTokenCount = rawOutput !== undefined
    const outputResult = rawOutput === undefined ? Result.succeed(0) : decodeCopilotFinite(rawOutput)
    // Missing counters still count as model activity; an explicit zero does not.
    if (
      !isTranscript &&
      !modelInvalid &&
      hasOutputTokenCount &&
      Result.isSuccess(outputResult) &&
      outputResult.success === 0
    )
      return

    if (model && Result.isSuccess(outputResult) && outputResult.success > 0) state.legHasPerTurnOutput = true

    state.candidates.push({
      kind: 'assistant',
      deduplicationKey: 'copilot:' + sessionId + ':' + String(data['messageId']),
      model,
      modelInvalid,
      transcriptFallback,
      outputTokens: Result.isSuccess(outputResult) ? outputResult.success : 0,
      tokensInvalid: Result.isFailure(outputResult),
      tools: toolFacts.tools,
      bashCommands: toolFacts.bashCommands,
      skills: toolFacts.skills,
      subagentType: state.currentSubagentType,
      subagentInvalid: state.currentSubagentInvalid,
      timestamp,
      timestampInvalid: event.timestamp !== undefined && event.timestamp !== null && Result.isFailure(timestampResult),
      userMessage: state.pendingUserMessage,
      userMessageInvalid: state.pendingUserMessageInvalid,
      userMessageVersion: state.userMessageVersion,
    })
  }

  function updateModel(raw: unknown, state: FoldState): void {
    if (raw === undefined || raw === null) return
    const result = decodeCopilotString(raw)
    if (Result.isSuccess(result)) {
      state.model = result.success
      state.modelInvalid = false
    } else {
      state.model = undefined
      state.modelInvalid = true
    }
  }

  /**
   * Counters are cumulative and the cache is append-only by key, so each leg serves the difference from the
   * previous one.
   * A total below its predecessor means the counters restarted, and is taken at face value. `inputTokens` detects
   * this because it includes cache, so any usage grows it.
   */
  function foldShutdown(data: Record<string, unknown>, timestamp: string, state: FoldState): void {
    const metrics = decodeCopilotRecord(data['modelMetrics'])
    if (Result.isFailure(metrics)) return
    const shutdownTimestamp = timestamp || timestampToISO(data['sessionStartTime']) || state.lastEventTimestamp
    const shutdownMs = Date.parse(shutdownTimestamp)
    // An unreadable stamp becomes +Infinity: the legs merge and subtract every row, which can only under-report.
    const timestampMs = Number.isFinite(shutdownMs) ? shutdownMs : Number.POSITIVE_INFINITY
    for (const [model, rawMetrics] of Object.entries(metrics.success)) {
      if (!model) continue
      if (!state.modelOrder.includes(model)) state.modelOrder.push(model)
      const modelMetrics = decodeCopilotRecord(rawMetrics)
      if (Result.isFailure(modelMetrics)) continue
      const usage = decodeCopilotRecord(modelMetrics.success['usage'])
      if (Result.isFailure(usage)) continue

      const legIndex = (state.legCounts.get(model) ?? 0) + 1
      state.legCounts.set(model, legIndex)

      let invalid = false
      const counters = new Map<string, number>()
      for (const key of [
        'inputTokens',
        'outputTokens',
        'cacheReadTokens',
        'cacheWriteTokens',
        'reasoningTokens',
      ] as const) {
        const raw = usage.success[key]
        if (raw === undefined) {
          counters.set(key, 0)
          continue
        }
        const result = decodeCopilotFinite(raw)
        if (Result.isFailure(result)) invalid = true
        else counters.set(key, Math.max(0, result.success))
      }
      if (invalid) {
        state.invalidRollups.add(model)
        continue
      }
      if (state.invalidRollups.has(model)) continue

      const billRaw = modelMetrics.success['totalNanoAiu']
      const bill = typeof billRaw === 'number' && Number.isFinite(billRaw) && billRaw >= 0 ? billRaw : undefined
      const cumulative: CumulativeUsage = {
        inputTokens: counters.get('inputTokens') ?? 0,
        outputTokens: counters.get('outputTokens') ?? 0,
        cacheReadTokens: counters.get('cacheReadTokens') ?? 0,
        cacheWriteTokens: counters.get('cacheWriteTokens') ?? 0,
        reasoningTokens: counters.get('reasoningTokens') ?? 0,
        nanoAiu: bill ?? 0,
      }
      const prevRaw = state.prevShutdown.get(model)
      state.prevShutdown.set(model, cumulative)
      const prev = prevRaw && cumulative.inputTokens < prevRaw.inputTokens ? undefined : prevRaw
      const delta = (key: keyof CumulativeUsage) => Math.max(0, cumulative[key] - (prev?.[key] ?? 0))

      const cacheReadTokens = delta('cacheReadTokens')
      const cacheWriteTokens = delta('cacheWriteTokens')
      const reasoningTokens = delta('reasoningTokens')
      const inputTokens = Math.max(0, delta('inputTokens') - cacheReadTokens - cacheWriteTokens)
      // The rollup owns output only when no per-turn event in this leg reported it.
      const outputTokens = state.legHasPerTurnOutput ? 0 : delta('outputTokens')
      // The bill does not reset at compaction, so its delta uses the raw predecessor. A lower figure is a restarted
      // bill.
      const nanoAiu =
        bill === undefined ? undefined : Math.max(0, bill - (prevRaw && bill >= prevRaw.nanoAiu ? prevRaw.nanoAiu : 0))

      if (
        inputTokens === 0 &&
        outputTokens === 0 &&
        cacheReadTokens === 0 &&
        cacheWriteTokens === 0 &&
        reasoningTokens === 0 &&
        nanoAiu === undefined
      )
        continue

      state.legs.push({
        model,
        legIndex,
        inputTokens,
        outputTokens,
        cacheReadTokens,
        cacheWriteTokens,
        reasoningTokens,
        nanoAiu: nanoAiu === 0 ? undefined : nanoAiu,
        timestamp: shutdownTimestamp,
        timestampMs,
        compactedAtMs: state.lastCompactionMs,
      })
    }
    state.legHasPerTurnOutput = false
  }

  return copilotParser(parseStream)
}
function createChatSessionParser(
  source: SessionSource,
  seenKeys: Set<string>,
  storeSessionIds: ReadonlySet<string>,
  agentHostUsageSessions: ReadonlySet<string>,
  context: CopilotParserContext,
): SessionParser {
  const parseStream: NonNullable<SessionParser['parseStream']> = onUnparsedCall =>
    Stream.unwrap(
      Effect.gen(function* () {
        let root: unknown = createReplayObject()
        // VS Code before 1.109 saved one flat JSON file and keeps it when it migrates. Both shapes share the same
        // dedup key.
        if (source.path.endsWith('.json')) {
          const flattened = yield* Effect.result(readTextEffect(source.path, 'utf8'))
          if (Result.isFailure(flattened) || flattened.success === null) return Stream.empty
          const decodedDocument = decodeCopilotJson(flattened.success)
          if (Result.isFailure(decodedDocument)) return Stream.empty
          root = decodedDocument.success
        } else {
          const readResult = yield* Effect.result(
            Stream.runForEach(
              readSessionLinesStream(source.path, undefined, {
                maxBytes: MAX_SESSION_FILE_BYTES,
                readFailure: 'fail',
              }),
              line =>
                Effect.sync(() => {
                  root = replayChatSessionJournalLine(root, typeof line === 'string' ? line : line.toString('utf8'))
                }),
            ),
          )
          if (Result.isFailure(readResult)) return Stream.empty
        }
        const decodedRoot = decodeCopilotRecord(root)
        if (Result.isFailure(decodedRoot)) return Stream.empty
        const session = decodedRoot.success
        const sessionId = readString(session['sessionId']) || basename(source.path).replace(/\.jsonl?$/, '')
        // The agent host records the same session under the same id, and that record carries the bill.
        if (storeSessionIds.has(sessionId) || agentHostUsageSessions.has(sessionId)) return Stream.empty
        const sessionCreatedAt = timestampToISO(session['creationDate'])
        const decodedRequests = decodeCopilotArray(session['requests'])
        if (Result.isFailure(decodedRequests)) return Stream.empty
        const inferredSessionModel = inferChatSessionModel(session, decodedRequests.success)

        return Stream.fromIterable(decodedRequests.success).pipe(
          Stream.mapEffect((rawReq, index) =>
            Effect.gen(function* () {
              const decodedRequest = decodeCopilotRecord(rawReq)
              if (Result.isFailure(decodedRequest)) return Result.fail(undefined)
              const request = decodedRequest.success
              const decodedResult = decodeCopilotRecord(request['result'])
              const decodedMetadata = Result.isSuccess(decodedResult)
                ? decodeCopilotRecord(decodedResult.success['metadata'])
                : Result.fail(undefined)
              const metadata = Result.isSuccess(decodedMetadata) ? decodedMetadata.success : createReplayObject()

              const requestId = readString(request['requestId']) || `request-${index}`
              const dedupKey = `copilot-chatsession:${sessionId}:${requestId}`
              if (seenKeys.has(dedupKey)) return Result.fail(undefined)
              seenKeys.add(dedupKey)

              const resolvedModel = metadata['resolvedModel']
              const modelId = request['modelId']
              const selectedModel = typeof resolvedModel === 'string' && resolvedModel ? resolvedModel : modelId
              if (selectedModel !== undefined && Result.isFailure(decodeCopilotString(selectedModel))) {
                if (onUnparsedCall) yield* onUnparsedCall
                return Result.fail(undefined)
              }
              const model = modelFromChatSessionRequest(request, metadata, inferredSessionModel)
              const inputResult =
                metadata['promptTokens'] === undefined
                  ? Result.succeed(0)
                  : decodeCopilotFinite(metadata['promptTokens'])
              const metadataOutputResult =
                metadata['outputTokens'] === undefined
                  ? Result.succeed(0)
                  : decodeCopilotFinite(metadata['outputTokens'])
              if (Result.isFailure(inputResult) || Result.isFailure(metadataOutputResult)) {
                if (onUnparsedCall) yield* onUnparsedCall
                return Result.fail(undefined)
              }

              // `metadata.promptTokens` and `outputTokens` describe only the last model call of a request.
              // `modelTotals` (Copilot Chat 0.69 on) sums them all, with cached tokens inside `inputTokens`.
              const totals = chatSessionModelTotals(request['modelTotals'])
              // GitHub's billed credits for the whole request, subagents included: the only exact price it carries.
              const nanoAiu = chatSessionNanoAiu(request['copilotCredits'])

              const decodedUsage = Result.isSuccess(decodedResult)
                ? decodeCopilotRecord(decodedResult.success['usage'])
                : Result.fail(undefined)
              const usage = Result.isSuccess(decodedUsage) ? decodedUsage.success : undefined
              const resultRecord = Result.isSuccess(decodedResult) ? decodedResult.success : undefined

              // A zero falls through, so the request's own total still applies; a malformed counter rejects the
              // request instead of pricing it as 0.
              const counterFrom = (candidates: readonly unknown[]): { value: number; invalid: boolean } => {
                for (const candidate of candidates) {
                  if (candidate === undefined || candidate === null) continue
                  const decoded = decodeCopilotFinite(candidate)
                  if (Result.isFailure(decoded)) return { value: 0, invalid: true }
                  if (decoded.success > 0) return { value: Math.max(0, decoded.success), invalid: false }
                }
                return { value: 0, invalid: false }
              }

              const prompt = counterFrom([
                metadata['promptTokens'],
                resultRecord?.['promptTokens'],
                request['promptTokens'],
                usage?.['promptTokens'],
                usage?.['prompt_tokens'],
              ])
              const completion = counterFrom([
                metadata['outputTokens'],
                request['completionTokens'],
                resultRecord?.['outputTokens'],
                request['outputTokens'],
                usage?.['completionTokens'],
                usage?.['completion_tokens'],
              ])
              const cacheRead = counterFrom([
                metadata['cacheReadTokens'],
                metadata['cachedTokens'],
                resultRecord?.['cacheReadTokens'],
                resultRecord?.['cachedTokens'],
                usage?.['cacheReadTokens'],
                usage?.['cache_read_tokens'],
                usage?.['cachedTokens'],
                usage?.['cached_tokens'],
              ])
              const cacheCreation = counterFrom([
                metadata['cacheCreationTokens'],
                metadata['cacheWriteTokens'],
                resultRecord?.['cacheCreationTokens'],
                resultRecord?.['cacheWriteTokens'],
                usage?.['cacheCreationTokens'],
                usage?.['cache_creation_tokens'],
                usage?.['cacheWriteTokens'],
                usage?.['cache_write_tokens'],
              ])
              if (prompt.invalid || completion.invalid || cacheRead.invalid || cacheCreation.invalid) {
                if (onUnparsedCall) yield* onUnparsedCall
                return Result.fail(undefined)
              }

              const inputTokens = totals ? totals.inputTokens : prompt.value
              const outputTokens = totals ? totals.outputTokens : completion.value
              const cacheReadTokens = totals ? totals.cacheReadTokens : cacheRead.value
              const cacheCreationTokens = totals ? 0 : cacheCreation.value
              if (
                inputTokens === 0 &&
                outputTokens === 0 &&
                cacheReadTokens === 0 &&
                cacheCreationTokens === 0 &&
                nanoAiu === undefined
              )
                return Result.fail(undefined)

              // The recorded tokens may describe only the last round, so the billed figure wins.
              const costUSD =
                nanoAiu !== undefined
                  ? nanoAiuToUsd(nanoAiu)
                  : context.pricing.calculateCost(
                      model,
                      inputTokens,
                      outputTokens,
                      cacheCreationTokens,
                      cacheReadTokens,
                      0,
                    )
              const timestamp = timestampToISO(request['timestamp']) || sessionCreatedAt
              return Result.succeed({
                provider: 'copilot' as const,
                sessionId,
                project: source.project,
                model,
                inputTokens,
                outputTokens,
                cacheCreationInputTokens: cacheCreationTokens,
                cacheReadInputTokens: cacheReadTokens,
                cachedInputTokens: 0,
                reasoningTokens: 0,
                webSearchRequests: 0,
                costUSD,
                tools: extractChatSessionTools(metadata),
                bashCommands: [],
                timestamp,
                speed: 'standard' as const,
                deduplicationKey: dedupKey,
                userMessage: extractChatSessionUserMessage(request),
                ...(source.workingDirectory
                  ? { projectPath: source.workingDirectory, workingDirectory: source.workingDirectory }
                  : {}),
              })
            }),
          ),
          Stream.filterMap(result => result),
        )
      }),
    )

  return copilotParser(parseStream)
}

// Input and cache tokens come from store rows; the shutdown rollup only adds what the rows miss. Output belongs to
// the journal's `assistant.message` when it records any.
// A compaction request has no message, so its row holds the only copy of its output.

/**
 * `id` alone is unsafe: a recreated database restarts its sequence, and the durable cache would take a new request
 * for a cached one. The hash separates them, while a restored backup still gives the same key.
 */
function sessionStoreContentHash(row: {
  model: string
  inputTokens: number
  outputTokens: number
  cacheReadTokens: number
  cacheWriteTokens: number
  reasoningTokens: number
  initiator: string
}): string {
  const material = [
    row.model,
    row.inputTokens,
    row.outputTokens,
    row.cacheReadTokens,
    row.cacheWriteTokens,
    row.reasoningTokens,
    row.initiator,
  ].join('|')
  return createHash('sha256').update(material).digest('hex').slice(0, 12)
}

/**
 * The store's own `repository` first, then the cwd's folder. Never a chat title, which would pollute the project
 * list.
 */
/**
 * No `path` helper: a synced store can carry the other platform's separators, which the host's `basename` would not
 * split.
 */
function lastPathSegment(path: string): string {
  const trimmed = path.replace(/[\\/]+$/, '')
  const cut = Math.max(trimmed.lastIndexOf('/'), trimmed.lastIndexOf('\\'))
  return cut >= 0 ? trimmed.slice(cut + 1) : trimmed
}

function resolveStoreProject(cwd: string | null, repository: string | null): string {
  const repo = readString(repository)
    .trim()
    .replace(/\.git$/, '')
  if (repo) {
    const name = lastPathSegment(repo)
    if (name) return name
  }
  const dir = readString(cwd).trim()
  if (dir) {
    const name = lastPathSegment(dir)
    if (name) return name
  }
  return 'copilot-cli'
}

/**
 * Must be parsed before any other source: it fills `storeRows` and `storeSessionIds`.
 * The CLI writes this file live, so a lock is routine: any database failure yields nothing and never aborts the
 * scan.
 */

/** Text is read as BLOB plus its type, so NULL and text stay distinct. */
const SESSION_STORE_USAGE_COLUMNS = `u.id,
  CASE WHEN typeof(u.session_id) = 'text' THEN CAST(u.session_id AS BLOB) ELSE NULL END AS session_id,
  typeof(u.session_id) AS session_id_type,
  CASE WHEN typeof(u.model) = 'text' THEN CAST(u.model AS BLOB) ELSE NULL END AS model,
  typeof(u.model) AS model_type,
  u.input_tokens, u.output_tokens,
  u.cache_read_tokens, u.cache_write_tokens, u.reasoning_tokens,
  CASE WHEN typeof(u.initiator) = 'text' THEN CAST(u.initiator AS BLOB) ELSE NULL END AS initiator,
  typeof(u.initiator) AS initiator_type,
  CASE WHEN typeof(u.created_at) = 'text' THEN CAST(u.created_at AS BLOB) ELSE NULL END AS created_at,
  typeof(u.created_at) AS created_at_type,
  CASE WHEN typeof(s.cwd) = 'text' THEN CAST(s.cwd AS BLOB) ELSE NULL END AS cwd,
  typeof(s.cwd) AS cwd_type,
  CASE WHEN typeof(s.repository) = 'text' THEN CAST(s.repository AS BLOB) ELSE NULL END AS repository,
  typeof(s.repository) AS repository_type`
const SESSION_STORE_USAGE_FROM = `
  FROM assistant_usage_events u
  LEFT JOIN sessions s ON s.id = u.session_id
  ORDER BY u.id ASC`

/** Richest first: older schemas lack `total_nano_aiu`. Only a `no such column` failure moves on to the next query. */
const SESSION_STORE_USAGE_SELECTS = [
  `SELECT ${SESSION_STORE_USAGE_COLUMNS}, u.total_nano_aiu${SESSION_STORE_USAGE_FROM}`,
  `SELECT ${SESSION_STORE_USAGE_COLUMNS}${SESSION_STORE_USAGE_FROM}`,
]

function querySessionStoreRows(db: SqliteDatabase): SessionStoreUsageRow[] {
  let lastError: unknown
  for (const sql of SESSION_STORE_USAGE_SELECTS) {
    try {
      return db.query<SessionStoreUsageRow>(sql)
    } catch (cause) {
      lastError = cause
    }
  }
  throw lastError
}

function createSessionStoreParser(
  source: SessionStoreSource,
  seenKeys: Set<string>,
  storeRows: Map<string, StoreRowUsage[]>,
  storeSessionIds: Set<string>,
  localSessionIds: ReadonlySet<string>,
  context: CopilotParserContext,
): SessionParser {
  const parseStream: NonNullable<SessionParser['parseStream']> = onUnparsedCall =>
    Stream.scoped(
      Stream.unwrap(
        Effect.gen(function* () {
          const opened = yield* sqlite.acquire(source.path).pipe(
            Effect.catch(error => {
              reportProviderIssue('copilot', fileErrorCode(error.cause, 'session-store-unreadable'), source.path)
              return Effect.succeed(null)
            }),
          )
          if (!opened) return Stream.empty
          const sourceRows = new Map<string, StoreRowUsage[]>()
          const rows = yield* sqlite
            .read(() => querySessionStoreRows(opened.db))
            .pipe(
              Effect.catch(error => {
                if (isScanAbortedError(error.cause)) return Effect.fail(error)
                reportProviderIssue('copilot', fileErrorCode(error.cause, 'session-store-unreadable'), source.path)
                return Effect.succeed(null)
              }),
            )
          if (!rows) return Stream.fromEffectDrain(closeCopilotDatabase(opened))

          const calls = Stream.fromIterable(rows).pipe(
            Stream.rechunk(1),
            Stream.mapEffect(candidate =>
              Effect.gen(function* () {
                const decodedRow = decodeSessionStoreUsageRow(candidate)
                if (Result.isFailure(decodedRow)) {
                  if (onUnparsedCall) yield* onUnparsedCall
                  return Result.fail(undefined)
                }
                const row = decodedRow.success
                const sessionId = blobToText(row.session_id)
                if (!sessionId) return Result.fail(undefined)

                // An empty model becomes 'unknown', which shows as unpriced; dropping the row would hide real
                // spend.
                const model = blobToText(row.model).trim() || 'unknown'
                const initiator = blobToText(row.initiator).trim()

                const cacheReadTokens = numberOrZero(row.cache_read_tokens)
                const cacheWriteTokens = numberOrZero(row.cache_write_tokens)
                const reasoningTokens = numberOrZero(row.reasoning_tokens)
                const rawInputTokens = numberOrZero(row.input_tokens)
                const rawOutputTokens = numberOrZero(row.output_tokens)

                // `input_tokens` includes cache reads and writes, which are billed separately.
                const inputTokens = Math.max(0, rawInputTokens - cacheReadTokens - cacheWriteTokens)

                // Failed or filtered requests the CLI still logs.
                if (inputTokens === 0 && cacheReadTokens === 0 && cacheWriteTokens === 0 && rawOutputTokens === 0)
                  return Result.fail(undefined)

                const coveredKey = `${sessionId}\n${model}`

                // Output has one owner, or it counts twice. With a local journal its per-turn events own it, so
                // this row yields 0; without one (an ACP host, the desktop app, a pruned session) this row holds
                // the only copy.
                // A compaction row always keeps its output, because it produces no `assistant.message`. See
                // appendStoreOutputCandidates for journals that record no output.
                const hasLocalJournal = localSessionIds.has(sessionId)
                const outputTokens = initiator === 'compaction' || !hasLocalJournal ? rawOutputTokens : 0

                // GitHub's figure is exact and includes subagent requests the store has no rows for.
                const nanoAiu =
                  typeof row.total_nano_aiu === 'number' &&
                  Number.isFinite(row.total_nano_aiu) &&
                  row.total_nano_aiu >= 0
                    ? row.total_nano_aiu
                    : undefined
                const costUSD =
                  nanoAiu !== undefined
                    ? nanoAiuToUsd(nanoAiu)
                    : yield* Effect.try({
                        try: () =>
                          context.pricing.calculateCost(
                            model,
                            inputTokens,
                            billableOutputTokens('copilot', outputTokens, reasoningTokens),
                            cacheWriteTokens,
                            cacheReadTokens,
                            0,
                          ),
                        catch: cause => (cause instanceof Error ? cause : new Error(String(cause), { cause })),
                      })

                const rowId = String(row.id)
                const contentHash = sessionStoreContentHash({
                  model,
                  inputTokens: rawInputTokens,
                  outputTokens: rawOutputTokens,
                  cacheReadTokens,
                  cacheWriteTokens,
                  reasoningTokens,
                  initiator,
                })
                const dedupKey = `copilot-store:${sessionId}:${rowId}:${contentHash}`

                const cwd = blobToText(row.cwd).trim() || null
                // The file's mtime keeps a row without a usable timestamp inside date ranges.
                const timestamp = timestampToISO(blobToText(row.created_at)) || source.mtime
                const timestampMs = Date.parse(timestamp)

                // Must run before the dedup return: a row already cached still has to be subtracted from the
                // journal's rollups.
                const rowList = sourceRows.get(coveredKey) ?? []
                rowList.push({
                  rowId,
                  contentHash,
                  timestamp,
                  timestampMs: Number.isFinite(timestampMs) ? timestampMs : Number.POSITIVE_INFINITY,
                  inputTokens,
                  outputTokens,
                  rawOutputTokens,
                  cacheReadTokens,
                  cacheWriteTokens,
                  reasoningTokens,
                  isCompaction: initiator === 'compaction',
                  outputServedByAlias: false,
                })
                sourceRows.set(coveredKey, rowList)
                storeSessionIds.add(sessionId)
                if (seenKeys.has(dedupKey)) return Result.fail(undefined)
                seenKeys.add(dedupKey)

                return Result.succeed({
                  provider: 'copilot',
                  sessionId,
                  project: resolveStoreProject(cwd, blobToText(row.repository) || null),
                  model,
                  inputTokens,
                  outputTokens,
                  cacheCreationInputTokens: cacheWriteTokens,
                  cacheReadInputTokens: cacheReadTokens,
                  cachedInputTokens: 0,
                  reasoningTokens,
                  webSearchRequests: 0,
                  costUSD,
                  // Real per-request counts, not estimates.
                  costIsEstimated: false,
                  tools: [],
                  bashCommands: [],
                  timestamp,
                  speed: 'standard' as const,
                  deduplicationKey: dedupKey,
                  userMessage: '',
                  ...(cwd ? { projectPath: cwd, workingDirectory: cwd } : {}),
                })
              }),
            ),
            Stream.filterMap(value => value),
          )
          const finish = Stream.fromEffect(
            Effect.gen(function* () {
              yield* closeCopilotDatabase(opened)
              for (const [key, rows] of sourceRows) storeRows.set(key, rows)
            }),
          ).pipe(Stream.drain)
          return Stream.concat(calls, finish)
        }),
      ),
    )
  return copilotParser(parseStream)
}

// The JetBrains plugin keeps each session in a Nitrite (H2 MVStore) .db of Java-serialized documents without token
// counts, so output is estimated from the reply text.

// Longest first, so "gpt-4.1-mini" matches before "gpt-4.1".
const JETBRAINS_MODEL_TOKENS = [
  'claude-opus-4.5',
  'claude-opus-4.1',
  'claude-opus-4',
  'claude-sonnet-4.5',
  'claude-sonnet-4',
  'gpt-5.3-codex',
  'gpt-5.3',
  'gpt-5.2',
  'gpt-5.1',
  'gpt-5-mini',
  'gpt-5',
  'gpt-4.1-mini',
  'gpt-4.1-nano',
  'gpt-4.1',
  'gpt-4o-mini',
  'gpt-4o',
  'gemini-2.5-pro',
  'gemini-2.0-flash',
  'o3-mini',
  'o4-mini',
  'o3',
]

/** Claude names use dots on disk (claude-opus-4.5) but dashes in the pricing tables. */
function normalizeJetBrainsModelName(raw: string): string {
  const t = raw.trim()
  if (!t) return ''
  if (t.startsWith('claude-')) return t.replace(/\./g, '-')
  return t
}

function findJetBrainsModelToken(s: string): string {
  for (const token of JETBRAINS_MODEL_TOKENS) {
    const escaped = token.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
    // "o3" must not match inside words like "iso3166".
    if (new RegExp(`(?<![A-Za-z0-9])${escaped}(?![A-Za-z0-9])`).test(s)) {
      return normalizeJetBrainsModelName(token)
    }
  }
  return ''
}

function inferJetBrainsModel(raw: string): string {
  return findJetBrainsModelToken(raw)
}

/**
 * The store records no workspace, so each referenced file is followed up to the nearest folder with a `.git` entry.
 * Undefined when none still exists on disk.
 */
function inferJetBrainsProject(raw: string): string | undefined {
  // Case is preserved because the paths are looked up on disk.
  const re = /file:\/\/(\/[^"\\]+?)(?:\\|")/g
  const seen = new Set<string>()
  let m: RegExpExecArray | null
  while ((m = re.exec(raw))) {
    let p = m[1]
    try {
      p = decodeURIComponent(p)
    } catch {
      /* leave as is */
    }
    const dir = p.slice(0, p.lastIndexOf('/'))
    if (dir.startsWith('/')) seen.add(dir)
  }
  if (seen.size === 0) return undefined

  for (const dir of seen) {
    const repo = findGitRepoRoot(dir)
    if (repo) return repo
  }
  return undefined
}

function findGitRepoRoot(dir: string): string | undefined {
  let cur = dir
  // Bounds the walk on odd paths.
  for (let i = 0; i < 40 && cur && cur !== '/'; i++) {
    if (existsSync(join(cur, '.git'))) {
      const name = basename(cur)
      return name || undefined
    }
    const parent = dirname(cur)
    if (parent === cur) break
    cur = parent
  }
  return undefined
}

/**
 * JetBrains Copilot 1.12+ writes a `projectName` string: the key bytes, then 0x74, a big-endian u16 length and the
 * UTF-8 bytes. Reading exactly `length` bytes keeps newlines and quotes from truncating it.
 */
function extractJetBrainsProjectName(raw: string): string | undefined {
  const re = /projectName\x74([\x00-\xff])([\x00-\xff])/g
  let m: RegExpExecArray | null
  while ((m = re.exec(raw))) {
    const len = (m[1]!.charCodeAt(0) << 8) | m[2]!.charCodeAt(0)
    // A huge length means this is a schema key, not a value.
    if (len < 1 || len > 128) continue
    const start = m.index + m[0].length
    // The file is read as latin1, but the value is UTF-8. Control characters mean this is not a name.
    const val = Buffer.from(raw.slice(start, start + len), 'latin1').toString('utf8')
    // eslint-disable-next-line no-control-regex -- the control-character test is the purpose here: it rejects decoded values that hold control bytes, meaning a non-value match.
    if (val.length > 0 && !/[\x00-\x1f]/.test(val)) return val
  }
  return undefined
}

// One .db holds many conversations. A reply is a `{"__first__":{"type":"Subgraph","value":"..."}}` blob, escaped
// several levels deep. Failed turns carry an error status and no reply, and cost $0.

type JBDbTurn = {
  replyText: string
  model: string
  errored: boolean
  // The chat tab that owns the turn.
  conversationId: string
  conversationTitle: string
  // Project label, or '' when the chat touched no files.
  conversationProject: string
}

type JBConversation = { id: string; title: string }

/** Record shape: `$<GUID> … name … value <title> … source copilot`. */
function extractJetBrainsConversations(raw: string): JBConversation[] {
  // The record is rewritten each time the title changes, so the last non-default title is the one shown in the IDE.
  const DEFAULT_TITLES = new Set(['New Agent Session', 'New Session', 'New Chat'])
  const byId = new Map<string, string>()
  const re = /\$([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})[\s\S]{0,8}name/g
  let m: RegExpExecArray | null
  while ((m = re.exec(raw))) {
    const id = m[1]
    const window = raw.slice(m.index, m.index + 400)
    // The title is the Java string between the `value` marker and `source`.
    const tm = window.match(/value.{1,6}?([\x20-\x7e]{3,80}?)t\x00\x06source/)
    if (!tm) continue
    const title = Buffer.from(tm[1].replace(/^[^A-Za-z0-9]*/, ''), 'latin1')
      .toString('utf8')
      .trim()
    if (!title) continue
    const existing = byId.get(id)
    if (existing && !DEFAULT_TITLES.has(existing) && DEFAULT_TITLES.has(title)) continue
    byId.set(id, title)
  }
  return [...byId.entries()].map(([id, title]) => ({ id, title }))
}

function matchJsonObject(raw: string, start: number): { chunk: string; end: number } {
  let depth = 0
  let inStr = false
  let esc = false
  let i = start
  for (; i < raw.length; i++) {
    const c = raw[i]
    if (esc) {
      esc = false
      continue
    }
    if (c === '\\') {
      esc = true
      continue
    }
    if (c === '"') {
      inStr = !inStr
      continue
    }
    if (inStr) continue
    if (c === '{') depth++
    else if (c === '}') {
      depth--
      if (depth === 0) {
        i++
        break
      }
    }
  }
  return { chunk: raw.slice(start, i), end: i }
}

/**
 * Ask mode keeps the reply in the `data` of a `Markdown` record; agent mode in the `reply` of an `AgentRound`
 * record.
 * The blob is unescaped one level at a time and read at the first depth that yields text: combining depths would
 * add truncated copies and inflate the estimate.
 */
function extractResponseText(blob: string): string {
  let s = blob
  for (let depth = 0; depth < 8; depth++) {
    // Decided by the presence of AgentRound, not by its reply: in agent mode the Markdown record is the user's
    // prompt, which must never be billed as output.
    const isAgentMode = /"type":"AgentRound"/.test(s)
    if (isAgentMode || /"type":"Markdown"/.test(s)) {
      const decoded = isAgentMode ? extractAgentRoundReplies(s) : extractMarkdownTexts(s)
      // The file is read as latin1, so decode as UTF-8 or multi-byte characters inflate the count.
      return Buffer.from(decoded.join('\n').trim(), 'latin1').toString('utf8')
    }
    // A single pass, so that `\\` and `\"` resolve together.
    const next = s.replace(/\\([\\"])/g, '$1')
    if (next === s) break
    s = next
  }
  return ''
}

/** Returns [] until `s` is unescaped to the right depth. `Error` and `Steps` records are not billable output. */
function extractMarkdownTexts(s: string): string[] {
  return extractRecordStrings(s, '"type":"Markdown"', '"data":"', 'text')
}

/** Empty on rounds with only tool calls. */
function extractAgentRoundReplies(s: string): string[] {
  return extractRecordStrings(s, '"type":"AgentRound"', '"data":"', 'reply')
}

/**
 * Reads each value as a delimited string literal, so quotes in the text never truncate it. Repeated texts are
 * dropped: the store keeps copies of each reply.
 */
function extractRecordStrings(s: string, marker: string, dataKey: string, field: string): string[] {
  const texts: string[] = []
  const seen = new Set<string>()
  const re = new RegExp(marker.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'), 'g')
  let m: RegExpExecArray | null
  while ((m = re.exec(s))) {
    const dk = s.indexOf(dataKey, m.index)
    if (dk === -1 || dk - m.index > 200) continue
    // Ends at the first unescaped quote.
    const start = dk + dataKey.length
    let i = start
    for (; i < s.length; i++) {
      if (s[i] !== '"') continue
      let bs = 0
      for (let j = i - 1; j >= start && s[j] === '\\'; j--) bs++
      if (bs % 2 === 0) break
    }
    const literal = s.slice(start, i)
    try {
      // The first parse removes one escape level, the second reads the document.
      const doc = JSON.parse(JSON.parse('"' + literal + '"') as string) as Record<string, unknown>
      const text = typeof doc[field] === 'string' ? (doc[field] as string) : ''
      if (text && !seen.has(text)) {
        seen.add(text)
        texts.push(text)
      }
    } catch {
      // wrong depth or not a matching record
    }
  }
  return texts
}

/**
 * The store keeps several copies of each reply, so they are deduplicated per conversation. A turn belongs to the
 * nearest conversation GUID before it.
 */
function extractJetBrainsDbTurns(raw: string): JBDbTurn[] {
  const conversations = extractJetBrainsConversations(raw)
  const convById = new Map(conversations.map(c => [c.id, c]))

  const turns: JBDbTurn[] = []
  const seenReplies = new Set<string>() // `${conversationId}::${reply}`
  const re = /\{"__first__":\{"type":"Subgraph"/g
  let m: RegExpExecArray | null
  while ((m = re.exec(raw))) {
    const { chunk, end } = matchJsonObject(raw, m.index)
    re.lastIndex = end

    let conversationId = ''
    let conversationTitle = ''
    let bestPos = -1
    for (const c of convById.values()) {
      const p = raw.lastIndexOf(c.id, m.index)
      if (p > bestPos) {
        bestPos = p
        conversationId = c.id
        conversationTitle = c.title
      }
    }

    const replyText = extractResponseText(chunk)
    const conversationProject = inferJetBrainsProject(chunk) ?? ''
    const model = findJetBrainsModelToken(chunk)
    // Requires an empty reply: a real answer may discuss an error.
    const hasErrorMarker = /error occurred|"isError":true|\\+"status\\+":\\+"(?:error|failed)\\+"/i.test(chunk)
    if (hasErrorMarker && !replyText) {
      turns.push({ replyText: '', model, errored: true, conversationId, conversationTitle, conversationProject })
      continue
    }
    if (!replyText) continue // steps or progress only
    const dedupeKey = `${conversationId}::${replyText}`
    if (seenReplies.has(dedupeKey)) continue
    seenReplies.add(dedupeKey)
    turns.push({ replyText, model, errored: false, conversationId, conversationTitle, conversationProject })
  }

  // Plugins up to 1.5.x keep all turns in one outer document instead of a blob per turn, with AgentRound records
  // one escape level deeper.
  if (turns.length === 0 && raw.includes('AgentRound')) {
    // The document follows one binary framing byte (0x81 in practice). Hex must match in either case, or an
    // uppercase UUID prices the whole session at $0.
    const outerDocRe =
      /[\x00-\x1f\x7f-\xff]\{"[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}":\{"type":"Value"/g
    let dm: RegExpExecArray | null
    while ((dm = outerDocRe.exec(raw))) {
      const docStart = dm.index + 1
      const { chunk, end } = matchJsonObject(raw, docStart)
      outerDocRe.lastIndex = end

      if (!chunk.includes('AgentRound')) continue

      let conversationId = ''
      let conversationTitle = ''
      let bestPos = -1
      for (const c of convById.values()) {
        const p = raw.lastIndexOf(c.id, docStart)
        if (p > bestPos) {
          bestPos = p
          conversationId = c.id
          conversationTitle = c.title
        }
      }

      const allReplies = extractResponseText(chunk)
      if (!allReplies) continue

      const conversationProject = inferJetBrainsProject(chunk) ?? ''
      const storeModel = findJetBrainsModelToken(chunk)

      // Replies can span lines, so the joined text cannot be split into turns: one call per document.
      const dedupeKey = `${conversationId}::${allReplies}`
      if (seenReplies.has(dedupeKey)) continue
      seenReplies.add(dedupeKey)

      turns.push({
        replyText: allReplies,
        model: storeModel,
        errored: false,
        conversationId,
        conversationTitle,
        conversationProject,
      })
    }
  }

  // Files are usually referenced only in the first turns, so a project found in any turn applies to the whole
  // conversation.
  const projByConv = new Map<string, string>()
  for (const t of turns) {
    if (t.conversationProject && !projByConv.has(t.conversationId)) {
      projByConv.set(t.conversationId, t.conversationProject)
    }
  }
  for (const t of turns) {
    if (!t.conversationProject) t.conversationProject = projByConv.get(t.conversationId) ?? ''
  }

  return turns
}

function createJetBrainsParser(
  source: JetBrainsSessionSource,
  seenKeys: Set<string>,
  context: CopilotParserContext,
): SessionParser {
  const parseStream: NonNullable<SessionParser['parseStream']> = () =>
    Stream.unwrap(
      Effect.gen(function* () {
        if (!source.dbPath) return Stream.empty
        const read = yield* Effect.result(readSessionFileEffect(source.dbPath, 'latin1'))
        if (Result.isFailure(read)) {
          if (isScanAbortedError(read.failure)) return yield* Effect.fail(read.failure)
          return Stream.empty
        }
        const dbRaw = read.success
        if (!dbRaw) return Stream.empty

        const sessionId = source.sessionId
        const storeModel = inferJetBrainsModel(dbRaw)
        const turns = extractJetBrainsDbTurns(dbRaw)
        const perContentIndex = new Map<string, number>()
        return Stream.fromIterable(turns).pipe(
          Stream.mapEffect(turn =>
            Effect.sync(() => {
              const convId = turn.conversationId || sessionId
              const contentHash = createHash('sha256').update(turn.replyText).digest('hex').slice(0, 12)
              const contentKey = `${convId}:${contentHash}`
              const nth = (perContentIndex.get(contentKey) ?? 0) + 1
              perContentIndex.set(contentKey, nth)
              const dedupKey = `copilot:jb:${convId}:${contentHash}:${nth}`
              if (seenKeys.has(dedupKey)) return Result.fail(undefined)
              seenKeys.add(dedupKey)

              const model = turn.model || storeModel || 'copilot-anthropic-auto'
              const outputTokens = turn.errored ? 0 : estimateTokens(turn.replyText)
              const costUSD = outputTokens > 0 ? context.pricing.calculateCost(model, 0, outputTokens, 0, 0, 0) : 0
              const project = source.projectName || turn.conversationProject || 'copilot-jetbrains'
              return Result.succeed({
                provider: 'copilot' as const,
                sessionId: convId,
                project,
                model,
                inputTokens: 0,
                outputTokens,
                cacheCreationInputTokens: 0,
                cacheReadInputTokens: 0,
                cachedInputTokens: 0,
                reasoningTokens: 0,
                webSearchRequests: 0,
                costUSD,
                costIsEstimated: true,
                tools: [],
                bashCommands: [],
                timestamp: source.mtime,
                speed: 'standard' as const,
                deduplicationKey: dedupKey,
                userMessage: turn.conversationTitle,
              })
            }),
          ),
          Stream.filterMap(result => result),
        )
      }),
    )

  return copilotParser(parseStream)
}

function createOtelParser(source: SessionSource, seenKeys: Set<string>, context: CopilotParserContext): SessionParser {
  const malformed = (onUnparsedCall?: Effect.Effect<void>) => onUnparsedCall ?? Effect.void
  const reportInvalid = (onUnparsedCall?: Effect.Effect<void>) =>
    Effect.as(malformed(onUnparsedCall), Result.fail(undefined))
  const query = <A extends Record<string, unknown>>(db: SqliteDatabase, sql: string, params?: unknown[]) =>
    sqlite.query<A>(db, sql, params)

  const parseStream: NonNullable<SessionParser['parseStream']> = onUnparsedCall =>
    Stream.scoped(
      Stream.unwrap(
        Effect.gen(function* () {
          const owned = yield* sqlite.acquire(source.path)
          const db = owned.db
          const conversationRows = yield* query(
            db,
            `SELECT DISTINCT
        CASE WHEN typeof(sa_conv.value) = 'text' THEN CAST(sa_conv.value AS BLOB) ELSE NULL END AS conversation_id,
        typeof(sa_conv.value) AS conversation_id_type,
        CASE
          WHEN sa_repo.value IS NULL THEN CAST('copilot-chat' AS BLOB)
          WHEN typeof(sa_repo.value) = 'text' THEN CAST(sa_repo.value AS BLOB)
          ELSE NULL
        END AS project,
        CASE WHEN sa_repo.value IS NULL THEN 'text' ELSE typeof(sa_repo.value) END AS project_type,
        MIN(s.start_time_ms) AS min_start
      FROM spans s
      LEFT JOIN span_attributes sa_conv
        ON s.span_id = sa_conv.span_id AND sa_conv.key = 'gen_ai.conversation.id'
      LEFT JOIN span_attributes sa_repo
        ON s.span_id = sa_repo.span_id AND sa_repo.key = 'github.copilot.git.repository'
      WHERE sa_conv.value IS NOT NULL
      GROUP BY sa_conv.value
      ORDER BY min_start DESC`,
          )

          const conversations = Stream.fromIterable(conversationRows).pipe(
            Stream.flatMap(candidate => {
              const decoded = decodeOtelConversationRow(candidate)
              if (Result.isFailure(decoded)) return Stream.fromEffect(reportInvalid(onUnparsedCall)).pipe(Stream.drain)
              const convRow = decoded.success
              const conversationId = blobToText(convRow.conversation_id)
              let project = blobToText(convRow.project)
              if (project.includes('/')) project = basename(project.replace(/\.git$/, ''))

              const conversationCalls = Effect.gen(function* () {
                const rawSpanIds = yield* query(
                  db,
                  `SELECT DISTINCT
              CASE WHEN typeof(s.span_id) = 'text' THEN CAST(s.span_id AS BLOB) ELSE NULL END AS span_id,
              typeof(s.span_id) AS span_id_type,
              CASE WHEN typeof(s.trace_id) = 'text' THEN CAST(s.trace_id AS BLOB) ELSE NULL END AS trace_id,
              typeof(s.trace_id) AS trace_id_type
              FROM spans s
              INNER JOIN span_attributes sa
                ON s.span_id = sa.span_id AND sa.key = 'gen_ai.conversation.id' AND sa.value = ?
              ORDER BY s.start_time_ms ASC`,
                  [conversationId],
                )
                const spanIds: Array<{ span_id: string; trace_id: string }> = []
                for (const raw of rawSpanIds) {
                  const parsed = decodeOtelSpanIdRow(raw)
                  if (Result.isSuccess(parsed)) {
                    spanIds.push({
                      span_id: blobToText(parsed.success.span_id),
                      trace_id: blobToText(parsed.success.trace_id),
                    })
                  } else if (onUnparsedCall) yield* onUnparsedCall
                }
                const traceIds = [...new Set(spanIds.map(row => row.trace_id))]
                if (traceIds.length === 0) return Stream.empty
                const placeholders = traceIds.map(() => '?').join(',')
                const rawSpans = yield* query(
                  db,
                  `SELECT
               CASE WHEN typeof(span_id) = 'text' THEN CAST(span_id AS BLOB) ELSE NULL END AS span_id,
               typeof(span_id) AS span_id_type,
               CASE WHEN typeof(trace_id) = 'text' THEN CAST(trace_id AS BLOB) ELSE NULL END AS trace_id,
               typeof(trace_id) AS trace_id_type,
               CASE WHEN typeof(operation_name) = 'text' THEN CAST(operation_name AS BLOB) ELSE NULL END AS operation_name,
               typeof(operation_name) AS operation_name_type,
               start_time_ms,
               CASE WHEN typeof(response_model) = 'text' THEN CAST(response_model AS BLOB) ELSE NULL END AS response_model,
               typeof(response_model) AS response_model_type
               FROM spans WHERE trace_id IN (${placeholders})`,
                  traceIds,
                )
                const spans: Array<{
                  span_id: string
                  trace_id: string
                  operation_name: string | null
                  start_time_ms: number
                  response_model: string | null
                }> = []
                for (const raw of rawSpans) {
                  const parsed = decodeOtelTraceSpanRow(raw)
                  if (Result.isSuccess(parsed)) {
                    spans.push({
                      span_id: blobToText(parsed.success.span_id),
                      trace_id: blobToText(parsed.success.trace_id),
                      operation_name: blobToText(parsed.success.operation_name),
                      start_time_ms: parsed.success.start_time_ms,
                      response_model: blobToText(parsed.success.response_model),
                    })
                  } else if (onUnparsedCall) yield* onUnparsedCall
                }
                const toolSpans = spans.filter(
                  span => span.operation_name === 'execute_tool' || span.operation_name === 'invoke_agent',
                )
                const toolMetadata = yield* Stream.fromIterable(toolSpans).pipe(
                  Stream.mapEffect(span => loadSpanAttributesFromTable(db, span.span_id, onUnparsedCall)),
                  Stream.runCollect,
                )
                const toolsByTrace = new Map<string, string[]>()
                const bashByTrace = new Map<string, string[]>()
                const subagentsByTrace = new Map<string, string[]>()
                for (const [index, span] of toolSpans.entries()) {
                  const attrs = toolMetadata[index]
                  if (!attrs) continue
                  if (span.operation_name === 'execute_tool') {
                    const rawToolName = attrs['gen_ai.tool.name'] as string | undefined
                    if (!rawToolName) continue
                    const tools = toolsByTrace.get(span.trace_id) ?? []
                    tools.push(normalizeTool(rawToolName))
                    toolsByTrace.set(span.trace_id, tools)
                    if (BASH_TOOL_NAMES.has(rawToolName)) {
                      const command = parseToolCommand(attrs['gen_ai.tool.call.arguments'])
                      if (command) {
                        const bash = bashByTrace.get(span.trace_id) ?? []
                        bash.push(...extractOtelBashCommands(command))
                        bashByTrace.set(span.trace_id, bash)
                      }
                    }
                  } else {
                    const parentSession = attrs['copilot_chat.parent_chat_session_id']
                    const agentName = attrs['gen_ai.agent.name'] as string | undefined
                    if (parentSession && agentName) {
                      const subs = subagentsByTrace.get(span.trace_id) ?? []
                      subs.push(agentName)
                      subagentsByTrace.set(span.trace_id, subs)
                    }
                  }
                }
                const chatSpans = spans.filter(span => span.operation_name === 'chat')
                return Stream.fromIterable(chatSpans).pipe(
                  Stream.mapEffect(span =>
                    Effect.gen(function* () {
                      const attrs = yield* loadSpanAttributesFromTable(db, span.span_id, onUnparsedCall)
                      const rawModel =
                        (attrs['gen_ai.response.model'] as string | undefined) ??
                        (attrs['gen_ai.request.model'] as string | undefined) ??
                        span.response_model ??
                        'unknown'
                      const inputTokens = Number(attrs['gen_ai.usage.input_tokens'] ?? 0)
                      const outputTokens = Number(attrs['gen_ai.usage.output_tokens'] ?? 0)
                      const cacheReadTokens = Number(attrs['gen_ai.usage.cache_read.input_tokens'] ?? 0)
                      const cacheCreationTokens = Number(attrs['gen_ai.usage.cache_creation.input_tokens'] ?? 0)
                      if (inputTokens === 0 && outputTokens === 0) return Result.fail(undefined)
                      const dedupKey = `copilot-otel:${span.span_id}`
                      if (seenKeys.has(dedupKey)) return Result.fail(undefined)
                      seenKeys.add(dedupKey)
                      const turnId = attrs['github.copilot.chat.turn.id'] as string | undefined
                      if (turnId) seenKeys.add(`copilot:${conversationId}:${turnId}`)
                      // A missing or blank model is priced as `unknown`; a non-string one is malformed, so the row
                      // is counted and omitted.
                      if (typeof rawModel !== 'string') {
                        if (onUnparsedCall) yield* onUnparsedCall
                        return Result.fail(undefined)
                      }
                      const model = rawModel.trim() ? rawModel : 'unknown'
                      const usageResult = decodeOtelCallUsage({
                        model,
                        inputTokens,
                        outputTokens,
                        cacheReadTokens,
                        cacheCreationTokens,
                      })
                      if (Result.isFailure(usageResult)) {
                        if (onUnparsedCall) yield* onUnparsedCall
                        return Result.fail(undefined)
                      }
                      const usage = usageResult.success
                      const costUSD = yield* Effect.try({
                        try: () =>
                          context.pricing.calculateCost(
                            usage.model,
                            usage.inputTokens,
                            usage.outputTokens,
                            usage.cacheCreationTokens,
                            usage.cacheReadTokens,
                            0,
                          ),
                        catch: cause => (cause instanceof Error ? cause : new Error(String(cause), { cause })),
                      })
                      return Result.succeed({
                        provider: 'copilot' as const,
                        sessionId: conversationId,
                        project,
                        model: usage.model,
                        inputTokens: usage.inputTokens,
                        outputTokens: usage.outputTokens,
                        cacheCreationInputTokens: usage.cacheCreationTokens,
                        cacheReadInputTokens: usage.cacheReadTokens,
                        cachedInputTokens: 0,
                        reasoningTokens: 0,
                        webSearchRequests: 0,
                        costUSD,
                        tools: toolsByTrace.get(span.trace_id) ?? [],
                        bashCommands: bashByTrace.get(span.trace_id) ?? [],
                        subagentTypes: subagentsByTrace.get(span.trace_id)?.length
                          ? subagentsByTrace.get(span.trace_id)
                          : undefined,
                        timestamp: epochToISO(span.start_time_ms),
                        speed: 'standard' as const,
                        deduplicationKey: dedupKey,
                        userMessage: '',
                      })
                    }),
                  ),
                  Stream.filterMap(value => value),
                )
              })
              return Stream.unwrap(conversationCalls)
            }),
          )
          const finish = Effect.gen(function* () {
            yield* closeCopilotDatabase(owned)
          })
          return Stream.concat(conversations, Stream.fromEffectDrain(finish))
        }),
      ),
    )
  return copilotParser(parseStream)
}

interface OTelSessionSource extends SessionSource {
  conversationId?: string
  sourceType: 'otel'
}

interface JsonlSessionSource extends SessionSource {
  sourceType: 'jsonl'
  // Decided by where the file was found, never by its contents: both layouts carry the producer `copilot-agent`. A
  // CLI session taken for a transcript would lose all its input and cache tokens.
  sessionKind: 'cli' | 'transcript'
}

interface ChatSessionSource extends SessionSource {
  sourceType: 'chatsession'
}

interface JetBrainsSessionSource extends SessionSource {
  sourceType: 'jetbrains'
  // Only for turns whose own GUID cannot be recovered.
  sessionId: string
  // Folder name, shared by the sibling kind folders: joins their projectName.
  storeId: string
  dbPath: string
  // The store has no reliable timestamp per turn, so the file's mtime places them on a day.
  mtime: string
  // Usually written only in the chat-sessions or chat-edit-sessions store, while the billable turns live in
  // chat-agent-sessions.
  projectName?: string
}

type StoreRowUsage = {
  // Together they make a stable key for output the journal hands over.
  rowId: string
  contentHash: string
  timestamp: string
  // +Infinity without a usable stamp: the subtraction then covers everything, which can only under-report.
  timestampMs: number
  // Uncached input only.
  inputTokens: number
  // What the row served: 0 when a local journal owns the output.
  outputTokens: number
  // What the CLI wrote, served by the journal parser when nothing else reports it.
  rawOutputTokens: number
  cacheReadTokens: number
  cacheWriteTokens: number
  reasoningTokens: number
  isCompaction: boolean
  outputServedByAlias: boolean
}

interface SessionStoreSource extends SessionSource {
  sourceType: 'sessionstore'
  // Fallback for rows without a usable `created_at`.
  mtime: string
}

function isOtelSource(source: SessionSource): source is OTelSessionSource {
  return (source as OTelSessionSource).sourceType === 'otel'
}

function isChatSessionSource(source: SessionSource): source is ChatSessionSource {
  return (source as ChatSessionSource).sourceType === 'chatsession'
}

function isJetBrainsSource(source: SessionSource): source is JetBrainsSessionSource {
  return (source as JetBrainsSessionSource).sourceType === 'jetbrains'
}

function isSessionStoreSource(source: SessionSource): source is SessionStoreSource {
  return (source as SessionStoreSource).sourceType === 'sessionstore'
}

class ProviderOperationError extends Schema.TaggedError<ProviderOperationError>()('ProviderOperationError', {
  provider: Schema.Literal('copilot'),
  operation: Schema.Literals(['read', 'readdir', 'stat']),
  path: Schema.String,
  cause: Schema.Defect(),
  message: Schema.String,
}) {}

function discoveryError(
  operation: ProviderOperationError['operation'],
  path: string,
  cause: unknown,
): ProviderOperationError {
  const error = cause instanceof Error ? cause : new Error(String(cause), { cause })
  return new ProviderOperationError({ provider: 'copilot', operation, path, cause: error, message: error.message })
}

function readDirectoryEffect(path: string): Effect.Effect<string[], Error> {
  return scanIo(() => readdir(path)).pipe(
    Effect.mapError(cause => (isScanAbortedError(cause) ? cause : discoveryError('readdir', path, cause))),
  )
}

function statEffect(path: string): Effect.Effect<Awaited<ReturnType<typeof stat>>, Error> {
  return scanIo(() => stat(path)).pipe(
    Effect.mapError(cause => (isScanAbortedError(cause) ? cause : discoveryError('stat', path, cause))),
  )
}

function readTextEffect(path: string, encoding: BufferEncoding): Effect.Effect<string | null, Error> {
  return readSessionFileEffect(path, encoding)
}

const findExistingFile = Effect.fnUntraced(function* (
  candidates: readonly string[],
): Effect.fn.Return<string | null, Error> {
  for (const candidate of candidates) {
    const fileInfo = yield* optionalDiscovery(statEffect(candidate), null)
    if (fileInfo?.isFile()) return candidate
  }
  return null
})

function optionalDiscovery<A>(effect: Effect.Effect<A, Error>, fallback: A): Effect.Effect<A, Error> {
  return effect.pipe(catchUnlessScanAborted(() => Effect.succeed(fallback)))
}

const workspaceJsonSchema = Schema.fromJsonString(Schema.Struct({ folder: Schema.optional(Schema.String) }))
const decodeWorkspaceJson = Schema.decodeUnknownResult(workspaceJsonSchema)

const discoverJsonlSessions = Effect.fnUntraced(function* (
  sessionStateDir: string,
  localSessionIds: Set<string>,
): Effect.fn.Return<JsonlSessionSource[], Error> {
  const sources: JsonlSessionSource[] = []
  const sessionDirs = yield* optionalDiscovery(readDirectoryEffect(sessionStateDir), [])

  for (const sessionId of sessionDirs) {
    const eventsPath = join(sessionStateDir, sessionId, 'events.jsonl')
    const fileInfo = yield* optionalDiscovery(statEffect(eventsPath), null)
    if (!fileInfo?.isFile()) continue
    // Its `assistant.message` events own the session's output.
    localSessionIds.add(sessionId)

    let project = sessionId
    let workingDirectory: string | undefined
    const yaml = yield* readTextEffect(join(sessionStateDir, sessionId, 'workspace.yaml'), 'utf8')
    const cwd = parseCwd(yaml ?? '')
    if (cwd) {
      project = basename(cwd)
      workingDirectory = cwd
    }
    sources.push({
      path: eventsPath,
      project,
      provider: 'copilot',
      sourceType: 'jsonl',
      sessionKind: 'cli',
      ...(workingDirectory ? { workingDirectory } : {}),
    })
  }
  return sources
})

const discoverOtelSessions = Effect.fnUntraced(function* (
  dbPath: string,
): Effect.fn.Return<OTelSessionSource[], Error> {
  // One source per file, so the database is opened once instead of once per conversation.
  const dbInfo = yield* optionalDiscovery(statEffect(dbPath), null)
  if (!dbInfo?.isFile()) return []
  return [{ path: dbPath, project: 'copilot-chat', provider: 'copilot', sourceType: 'otel' }]
})

/**
 * One source for the whole file, which spans every project. The project here is a placeholder: each row takes its
 * own from the `sessions` table.
 */
const discoverSessionStoreSessions = Effect.fnUntraced(function* (
  dbPath: string,
): Effect.fn.Return<SessionStoreSource[], Error> {
  const dbInfo = yield* optionalDiscovery(statEffect(dbPath), null)
  if (!dbInfo?.isFile()) return []
  return [
    {
      path: dbPath,
      project: 'copilot-cli',
      provider: 'copilot',
      sourceType: 'sessionstore',
      mtime: dbInfo.mtime.toISOString(),
    },
  ]
})

const JETBRAINS_SESSION_KINDS = ['chat-agent-sessions', 'chat-sessions', 'chat-edit-sessions']

const JETBRAINS_DB_NAMES: Record<string, string> = {
  'chat-agent-sessions': 'copilot-agent-sessions-nitrite.db',
  'chat-sessions': 'copilot-chat-nitrite.db',
  'chat-edit-sessions': 'copilot-edit-sessions-nitrite.db',
}

const findNitriteDbPath = Effect.fnUntraced(function* (
  storeDir: string,
  kind: string,
): Effect.fn.Return<string | null, Error> {
  const known = JETBRAINS_DB_NAMES[kind]
  if (known) {
    const p = join(storeDir, known)
    const fileStat = yield* optionalDiscovery(statEffect(p), null)
    if (fileStat?.isFile()) return p
  }
  const files = yield* optionalDiscovery(readDirectoryEffect(storeDir), [])
  const db = files.find(f => f.endsWith('-nitrite.db'))
  return db ? join(storeDir, db) : null
})

const discoverJetBrainsSessions = Effect.fnUntraced(function* (
  root: string,
): Effect.fn.Return<JetBrainsSessionSource[], Error> {
  const sources: JetBrainsSessionSource[] = []
  const ideDirs = yield* optionalDiscovery(readDirectoryEffect(root), [])

  for (const ide of ideDirs) {
    for (const kind of JETBRAINS_SESSION_KINDS) {
      const kindDir = join(root, ide, kind)
      const storeDirs = yield* optionalDiscovery(readDirectoryEffect(kindDir), [])

      for (const storeId of storeDirs) {
        const storeDir = join(kindDir, storeId)
        const dbPath = yield* findNitriteDbPath(storeDir, kind)
        if (!dbPath) continue

        const dbStat = yield* optionalDiscovery(statEffect(dbPath), null)
        const mtime = (dbStat?.mtime ?? new Date(0)).toISOString()

        sources.push({
          path: dbPath,
          project: 'copilot-jetbrains',
          provider: 'copilot',
          sourceType: 'jetbrains',
          sessionId: storeId,
          storeId,
          dbPath,
          mtime,
        })
      }
    }
  }

  // The label usually sits in a sibling kind's store, not in the one with the billable turns.
  yield* resolveJetBrainsProjectNames(sources)

  return sources
})

/** Best effort: a failed read leaves projectName undefined. */
const resolveJetBrainsProjectNames = Effect.fnUntraced(function* (
  sources: JetBrainsSessionSource[],
): Effect.fn.Return<void, Error> {
  const byStore = new Map<string, string>()
  for (const src of sources) {
    if (!src.dbPath || byStore.has(src.storeId)) continue
    const raw = yield* readTextEffect(src.dbPath, 'latin1')
    if (!raw) continue
    const name = extractJetBrainsProjectName(raw)
    if (name) byStore.set(src.storeId, name)
  }
  for (const src of sources) {
    const name = byStore.get(src.storeId)
    if (name) src.projectName = name
  }
})

export function getVSCodeWorkspaceStorageDirs(home: string, os: string): string[] {
  const j = os === 'win32' ? win32.join : posix.join
  if (os === 'darwin') {
    return [
      j(home, 'Library', 'Application Support', 'Code', 'User', 'workspaceStorage'),
      j(home, 'Library', 'Application Support', 'Code - Insiders', 'User', 'workspaceStorage'),
      j(home, 'Library', 'Application Support', 'VSCodium', 'User', 'workspaceStorage'),
    ]
  }
  if (os === 'linux') {
    return [
      j(home, '.config', 'Code', 'User', 'workspaceStorage'),
      j(home, '.config', 'Code - Insiders', 'User', 'workspaceStorage'),
      j(home, '.config', 'VSCodium', 'User', 'workspaceStorage'),
    ]
  }
  return [
    j(home, 'AppData', 'Roaming', 'Code', 'User', 'workspaceStorage'),
    j(home, 'AppData', 'Roaming', 'Code - Insiders', 'User', 'workspaceStorage'),
    j(home, 'AppData', 'Roaming', 'VSCodium', 'User', 'workspaceStorage'),
  ]
}

export function getVSCodeGlobalStorageDirs(home: string, os: string): string[] {
  const j = os === 'win32' ? win32.join : posix.join
  if (os === 'darwin') {
    return [
      j(home, 'Library', 'Application Support', 'Code', 'User', 'globalStorage'),
      j(home, 'Library', 'Application Support', 'Code - Insiders', 'User', 'globalStorage'),
      j(home, 'Library', 'Application Support', 'VSCodium', 'User', 'globalStorage'),
    ]
  }
  if (os === 'linux') {
    return [
      j(home, '.config', 'Code', 'User', 'globalStorage'),
      j(home, '.config', 'Code - Insiders', 'User', 'globalStorage'),
      j(home, '.config', 'VSCodium', 'User', 'globalStorage'),
    ]
  }
  return [
    j(home, 'AppData', 'Roaming', 'Code', 'User', 'globalStorage'),
    j(home, 'AppData', 'Roaming', 'Code - Insiders', 'User', 'globalStorage'),
    j(home, 'AppData', 'Roaming', 'VSCodium', 'User', 'globalStorage'),
  ]
}

// Remote URIs (vscode-remote, ssh, wsl) have no local path: they yield undefined rather than an invented identity.
function copilotWorkspaceFsPath(uri: string): string | undefined {
  if (!uri.startsWith('file://')) return undefined
  let path = uri.slice('file://'.length)
  try {
    path = decodeURIComponent(path)
  } catch {
    // malformed percent encoding: keep as is
  }
  // file:///C:/work -> C:/work
  return path.replace(/^\/([a-zA-Z]:\/)/, '$1')
}

const resolveWorkspaceProject = Effect.fnUntraced(function* (
  wsDir: string,
  hashDir: string,
): Effect.fn.Return<{ project: string; workingDirectory?: string }, Error> {
  let project = hashDir
  let workingDirectory: string | undefined
  const wsJson = yield* readTextEffect(join(wsDir, hashDir, 'workspace.json'), 'utf8')
  if (wsJson) {
    const decoded = decodeWorkspaceJson(wsJson)
    if (Result.isSuccess(decoded) && decoded.success.folder !== undefined) {
      const fsPath = copilotWorkspaceFsPath(decoded.success.folder)
      if (fsPath) {
        const clean = fsPath.replace(/\/+$/, '')
        const name = basename(clean)
        if (name) project = name
        if (clean) workingDirectory = clean
      } else {
        // A remote URI still gives a useful label.
        const name = basename(decoded.success.folder.replace(/\/+$/, ''))
        if (name) project = name
      }
    }
  }
  return workingDirectory ? { project, workingDirectory } : { project }
})

/** `.jsonl` is the current delta journal, `.json` the flat document from before VS Code 1.109. */
function isChatSessionFile(file: string): boolean {
  return file.endsWith('.jsonl') || file.endsWith('.json')
}

const hasChatSessionFiles = Effect.fnUntraced(function* (chatSessionsDir: string): Effect.fn.Return<boolean, Error> {
  const files = yield* optionalDiscovery(readDirectoryEffect(chatSessionsDir), [])

  for (const file of files) {
    if (!isChatSessionFile(file)) continue
    const s = yield* optionalDiscovery(statEffect(join(chatSessionsDir, file)), null)
    if (s?.isFile()) return true
  }
  return false
})

const discoverWorkspaceChatSessions = Effect.fnUntraced(function* (
  workspaceStorageDirs: string[],
): Effect.fn.Return<ChatSessionSource[], Error> {
  const sources: ChatSessionSource[] = []

  for (const wsDir of workspaceStorageDirs) {
    const hashDirs = yield* optionalDiscovery(readDirectoryEffect(wsDir), [])

    for (const hashDir of hashDirs) {
      const chatSessionsDir = join(wsDir, hashDir, 'chatSessions')
      const files = yield* optionalDiscovery(readDirectoryEffect(chatSessionsDir), [])

      const { project, workingDirectory } = yield* resolveWorkspaceProject(wsDir, hashDir)
      for (const file of files) {
        if (!isChatSessionFile(file)) continue
        const path = join(chatSessionsDir, file)
        const s = yield* optionalDiscovery(statEffect(path), null)
        if (!s?.isFile()) continue
        sources.push({
          path,
          project,
          provider: 'copilot',
          sourceType: 'chatsession',
          ...(workingDirectory ? { workingDirectory } : {}),
        })
      }
    }
  }

  return sources
})

const discoverEmptyWindowChatSessions = Effect.fnUntraced(function* (
  globalStorageDirs: string[],
): Effect.fn.Return<ChatSessionSource[], Error> {
  const sources: ChatSessionSource[] = []

  for (const globalDir of globalStorageDirs) {
    const chatSessionsDir = join(globalDir, 'emptyWindowChatSessions')
    const files = yield* optionalDiscovery(readDirectoryEffect(chatSessionsDir), [])

    for (const file of files) {
      if (!isChatSessionFile(file)) continue
      const path = join(chatSessionsDir, file)
      const s = yield* optionalDiscovery(statEffect(path), null)
      if (!s?.isFile()) continue
      sources.push({
        path,
        project: 'copilot-chat',
        provider: 'copilot',
        sourceType: 'chatsession',
      })
    }
  }

  return sources
})

const discoverTranscriptSessions = Effect.fnUntraced(function* (
  workspaceStorageDirs: string[],
): Effect.fn.Return<JsonlSessionSource[], Error> {
  const sources: JsonlSessionSource[] = []

  for (const wsDir of workspaceStorageDirs) {
    const hashDirs = yield* optionalDiscovery(readDirectoryEffect(wsDir), [])

    for (const hashDir of hashDirs) {
      const chatSessionsDir = join(wsDir, hashDir, 'chatSessions')
      if (yield* hasChatSessionFiles(chatSessionsDir)) continue

      const transcriptsDir = join(wsDir, hashDir, 'GitHub.copilot-chat', 'transcripts')
      const { project, workingDirectory } = yield* resolveWorkspaceProject(wsDir, hashDir)
      const transcriptFiles = yield* optionalDiscovery(readDirectoryEffect(transcriptsDir), [])

      for (const file of transcriptFiles) {
        if (!file.endsWith('.jsonl')) continue
        const s = yield* optionalDiscovery(statEffect(join(transcriptsDir, file)), null)
        if (!s?.isFile()) continue
        sources.push({
          path: join(transcriptsDir, file),
          project,
          provider: 'copilot',
          sourceType: 'jsonl',
          sessionKind: 'transcript',
          ...(workingDirectory ? { workingDirectory } : {}),
        })
      }
    }
  }

  return sources
})

export function createCopilotProvider(
  sessionStateDir?: string,
  workspaceStorageDir?: string,
  globalStorageDir?: string,
  jetbrainsDir?: string,
  paths?: AppPaths,
): Provider {
  /**
   * Keyed `${sessionId}\n${model}`. Shared between parsers, so the store must be discovered first. Holds rows, not
   * totals, because each rollup leg subtracts only those in its own interval.
   */
  const storeRows = new Map<string, StoreRowUsage[]>()

  /**
   * Sessions with billed usage. A VS Code chat journal with the same id describes the same requests and is left
   * out.
   */
  const agentHostUsageSessions = new Set<string>()

  /** Sessions the store has billed; their VS Code chat journals are left out too. */
  const storeSessionIds = new Set<string>()

  /**
   * Sessions with a local `events.jsonl`, whose store rows yield no output. Never cleared: after an aborted
   * discovery an empty set would double-count output, while a stale id can only under-report.
   */
  const localSessionIds = new Set<string>()

  function getWsDirs(resolved: AppPaths): string[] {
    if (workspaceStorageDir !== undefined) return [workspaceStorageDir]
    const envDir = overrideFor(resolved, 'WATCHTOWER_COPILOT_WS_STORAGE_DIR')
    if (envDir) return [envDir]
    return getVSCodeWorkspaceStorageDirs(homedir(), platform())
  }

  function getGlobalDirs(resolved: AppPaths): string[] {
    if (globalStorageDir !== undefined) return [globalStorageDir]
    const envDir = overrideFor(resolved, 'WATCHTOWER_COPILOT_GLOBAL_STORAGE_DIR')
    if (envDir) return [envDir]
    return getVSCodeGlobalStorageDirs(homedir(), platform())
  }

  function getSessionStorePath(resolved: AppPaths): string {
    return getCopilotSessionStoreDbCandidate(sessionStateDir, resolved)
  }

  const discoverEffect = Effect.fn('discoverCopilotSessions')(function* (): Effect.fn.Return<
    SessionSource[],
    Error,
    AppConfig
  > {
    const sources: SessionSource[] = []
    const resolved = yield* resolveAppPaths(paths)

    // Must come first: its parser fills the rows that events.jsonl rollups subtract.
    sources.push(...(yield* discoverSessionStoreSessions(getSessionStorePath(resolved))))

    // Takes precedence over the chat journals, which describe the same turns under other ids.
    const disableOtel = overrideFor(resolved, 'WATCHTOWER_COPILOT_DISABLE_OTEL') === '1'
    let discoveredOtel = false
    if (!disableOtel) {
      const dbPath = yield* findExistingFile(getAgentTracesDbCandidates(resolved))
      if (dbPath) {
        const otelSources = yield* discoverOtelSessions(dbPath)
        discoveredOtel = otelSources.length > 0
        sources.push(...otelSources)
      }
    }

    sources.push(
      ...(yield* discoverJsonlSessions(getCopilotSessionStateDir(sessionStateDir, resolved), localSessionIds)),
    )
    if (!discoveredOtel) {
      sources.push(...(yield* discoverWorkspaceChatSessions(getWsDirs(resolved))))
      sources.push(...(yield* discoverEmptyWindowChatSessions(getGlobalDirs(resolved))))
    }
    sources.push(...(yield* discoverTranscriptSessions(getWsDirs(resolved))))
    sources.push(...(yield* discoverJetBrainsSessions(getJetBrainsCopilotRoot(jetbrainsDir, resolved))))
    return sources
  })

  const discover = () => Effect.suspend(() => discoverEffect())

  return {
    name: 'copilot',
    displayName: 'Copilot',
    durableSources: true,

    modelDisplayName(model: string): string {
      for (const [key, display] of modelDisplayEntries) {
        if (model.includes(key)) return display
      }
      return model
    },

    toolDisplayName(rawTool: string): string {
      return normalizeTool(rawTool)
    },

    discoverSessionsEffect: discover,

    createSessionParser(
      source: SessionSource,
      seenKeys: Set<string>,
      _dateRange?: DateRange,
      context?: ProviderScanContext,
    ): SessionParser {
      const parserContext: CopilotParserContext = {
        ...context,
        pricing: context?.pricing ?? captureScanPricing(),
      }
      // `seenKeys` is shared, so a call already served by one source is skipped by the others.
      if (isSessionStoreSource(source)) {
        return createSessionStoreParser(source, seenKeys, storeRows, storeSessionIds, localSessionIds, parserContext)
      }
      if (isOtelSource(source)) {
        return createOtelParser(source, seenKeys, parserContext)
      }
      if (isChatSessionSource(source)) {
        return createChatSessionParser(source, seenKeys, storeSessionIds, agentHostUsageSessions, parserContext)
      }
      if (isJetBrainsSource(source)) {
        return createJetBrainsParser(source, seenKeys, parserContext)
      }
      return createJsonlParser(source, seenKeys, storeRows, localSessionIds, agentHostUsageSessions, parserContext)
    },
  }
}

export const copilot = createCopilotProvider()
