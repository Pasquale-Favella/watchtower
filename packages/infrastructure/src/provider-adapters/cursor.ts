import * as fsPromises from 'node:fs/promises'

import type { DateRange } from '@watchtower/core/domain/observations/types'
import { extractBashCommands } from '@watchtower/core/ingestion/parsers/bash-utils'
import { estimateTokensFromChars } from '@watchtower/core/ingestion/parsers/token-estimate'
import { parsedProviderCallSchema } from '@watchtower/shared/schemas/providers'
import * as Clock from 'effect/Clock'
import * as Effect from 'effect/Effect'
import * as FileSystem from 'effect/FileSystem'
import * as Result from 'effect/Result'
import * as Schema from 'effect/Schema'
import * as Stream from 'effect/Stream'
import { existsSync, statSync } from 'fs'
import { homedir } from 'os'
import { join } from 'path'

import { type AppConfig, resolveAppPaths } from '../config/app-config.js'
import { type AppPaths, readOptionalEnv } from '../config/environment.js'
import { readCachedResultsEffect, writeCachedResultsEffect } from '../ingestion/cursor-cache.js'
import { fileErrorCode, queueLogRecord, reportProviderIssue } from '../ingestion/file-errors.js'
import { scanIo } from '../ingestion/scan-io.js'
import { blobToText, isSqliteAvailable, isSqliteBusyError, type SqliteDatabase } from '../ingestion/sqlite.js'
import { captureScanPricing } from '../pricing/models.js'
import { makeProviderSqlite, type ProviderDatabaseError } from './provider-sqlite.js'
import type { ParsedProviderCall, Provider, ProviderScanContext, SessionParser, SessionSource } from './types.js'

/** Matches the 6-month cap of the "all" period in cli-date.ts. */
const CURSOR_MAX_LOOKBACK_MONTHS = 6

export function getCursorTimeFloor(dateRange?: DateRange, now = new Date()): string {
  const maxStart = new Date(now.getFullYear(), now.getMonth() - CURSOR_MAX_LOOKBACK_MONTHS, now.getDate())
  const start = dateRange?.start ?? maxStart
  const effective = start < maxStart ? maxStart : start
  return effective.toISOString()
}

const CURSOR_COST_MODEL = 'claude-sonnet-4-5'

const sqlite = makeProviderSqlite('cursor')
const openCursorDatabase = sqlite.openOwned
const closeCursorDatabase = sqlite.closeOwned

function queryCursorRows(
  db: SqliteDatabase,
  sql: string,
  params?: ReadonlyArray<unknown>,
): Effect.Effect<unknown[], ProviderDatabaseError> {
  return sqlite.query(db, sql, params)
}

const modelDisplayNames: Record<string, string> = {
  'claude-4.5-opus-high-thinking': 'Opus 4.5 (Thinking)',
  'claude-4-opus': 'Opus 4',
  'claude-4-sonnet-thinking': 'Sonnet 4 (Thinking)',
  'claude-4.5-sonnet-thinking': 'Sonnet 4.5 (Thinking)',
  'claude-4.6-sonnet': 'Sonnet 4.6',
  'composer-1': 'Composer 1',
  'grok-code-fast-1': 'Grok Code Fast',
  'gemini-3-pro': 'Gemini 3 Pro',
  'gpt-5.2-low': 'GPT-5.2 Low',
  'gpt-5.2': 'GPT-5.2',
  'gpt-5.1-codex-high': 'GPT-5.1 Codex',
  'gpt-5': 'GPT-5',
  'gpt-4.1': 'GPT-4.1',
  'cursor-auto': 'Cursor (auto)',
}

type BubbleRow = {
  bubble_key: string
  input_tokens: number | null
  output_tokens: number | null
  model: string | null
  created_at: string | null
  request_id: string | null
  user_text: Uint8Array | string | null
  text_length: number | null
  bubble_type: number | null
  code_blocks: Uint8Array | string | null
  // Only set by the paged scan (BUBBLE_QUERY_PAGE).
  rid?: number
}

const bubbleRowSchema = Schema.Struct({
  bubble_key: Schema.String,
  input_tokens: Schema.NullOr(Schema.Finite),
  output_tokens: Schema.NullOr(Schema.Finite),
  model: Schema.NullOr(Schema.String),
  created_at: Schema.NullOr(Schema.String),
  request_id: Schema.NullOr(Schema.String),
  user_text: Schema.NullOr(Schema.Union([Schema.Uint8Array, Schema.String])),
  text_length: Schema.NullOr(Schema.Finite),
  bubble_type: Schema.NullOr(Schema.Finite),
  code_blocks: Schema.NullOr(Schema.Union([Schema.Uint8Array, Schema.String])),
  rid: Schema.optional(Schema.Finite),
})
const decodeBubbleRow = Schema.decodeUnknownResult(bubbleRowSchema)

function decodeBubbleRows(values: ReadonlyArray<unknown>): { rows: BubbleRow[]; skipped: number } {
  const rows: BubbleRow[] = []
  let skipped = 0
  for (const value of values) {
    const decoded = decodeBubbleRow(value)
    if (Result.isFailure(decoded)) {
      skipped++
      continue
    }
    rows.push(decoded.success)
  }
  return { rows, skipped }
}

const agentKvRowSchema = Schema.Struct({
  role: Schema.NullOr(Schema.String),
  content: Schema.NullOr(Schema.Union([Schema.Uint8Array, Schema.String])),
  request_id: Schema.NullOr(Schema.String),
  model: Schema.NullOr(Schema.String),
})
const decodeAgentKvRow = Schema.decodeUnknownResult(agentKvRowSchema)

function getCursorDbPath(): string {
  if (process.platform === 'darwin') {
    return join(homedir(), 'Library', 'Application Support', 'Cursor', 'User', 'globalStorage', 'state.vscdb')
  }
  if (process.platform === 'win32') {
    return join(homedir(), 'AppData', 'Roaming', 'Cursor', 'User', 'globalStorage', 'state.vscdb')
  }
  return join(homedir(), '.config', 'Cursor', 'User', 'globalStorage', 'state.vscdb')
}

function getCursorWorkspaceStorageDir(globalDbPath: string): string {
  // Derived from the global database path so an override moves both: User/globalStorage/state.vscdb and
  // User/workspaceStorage.
  const userDir = join(globalDbPath, '..', '..')
  return join(userDir, 'workspaceStorage')
}

// Bubble rows in the global database carry no workspace. Each `workspaceStorage/<hash>/` links the two:
// `workspace.json` has the folder URI, and `composer.composerData` in its `state.vscdb` lists the composer ids.
type WorkspaceMapping = {
  composerToWorkspace: Map<string, string> // composerId -> folder URI
  workspaceProjectName: Map<string, string> // folder URI -> sanitized project name
}

function getComposerFilter(
  workspaceTag: string,
  workspaceMap: WorkspaceMapping | null,
): { readonly composers: Set<string> | null; readonly mode: 'include' | 'exclude' } {
  if (workspaceTag === '__all__' || workspaceMap === null) return { composers: null, mode: 'include' }
  if (workspaceTag === ORPHAN_TAG) {
    return { composers: new Set(workspaceMap.composerToWorkspace.keys()), mode: 'exclude' }
  }
  const composers = new Set<string>()
  for (const [composerId, folder] of workspaceMap.composerToWorkspace) {
    if (folder === workspaceTag) composers.add(composerId)
  }
  return { composers, mode: 'include' }
}

const ORPHAN_TAG = '__orphan__'
// For composers not registered in any workspace.
const ORPHAN_PROJECT = 'cursor'

function sanitizeWorkspaceUri(uri: string): string {
  // Must match Claude's slugs, so the same path gives the same project key in both providers.
  // file:///Users/me/myproject -> -Users-me-myproject; vscode-remote://wsl+Ubuntu/home/me/proj ->
  // -wsl-Ubuntu-home-me-proj
  let path: string
  if (uri.startsWith('file://')) {
    path = uri.slice('file://'.length)
  } else {
    path = uri.replace(/^[^:]+:\/\//, '/').replace(/\+/g, '-')
  }
  try {
    path = decodeURIComponent(path)
  } catch {
    // malformed percent encoding: keep as is
  }
  return path.replace(/\/+/g, '-')
}

// Remote URIs (vscode-remote, ssh, wsl) have no local path: they yield undefined rather than an invented identity.
export function workspaceFsPath(uri: string): string | undefined {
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

let workspaceMapCache: WorkspaceMapping | null = null
let workspaceMapCacheRoot: string | null = null

// Without a checkout the call stays in the orphan bucket.
export function attachWorkspacePaths(call: ParsedProviderCall, workspacePath: string | undefined): ParsedProviderCall {
  return workspacePath ? { ...call, projectPath: workspacePath, workingDirectory: workspacePath } : call
}

export function clearCursorWorkspaceMapCache(): void {
  workspaceMapCache = null
  workspaceMapCacheRoot = null
}

const workspaceJsonSchema = Schema.fromJsonString(Schema.Struct({ folder: Schema.optional(Schema.String) }))
const decodeWorkspaceJson = Schema.decodeUnknownResult(workspaceJsonSchema)
const workspaceComposersSchema = Schema.fromJsonString(
  Schema.Struct({ allComposers: Schema.optional(Schema.Array(Schema.Unknown)) }),
)
const decodeWorkspaceComposers = Schema.decodeUnknownResult(workspaceComposersSchema)
const workspaceComposerSchema = Schema.Struct({ composerId: Schema.optional(Schema.Unknown) })
const decodeWorkspaceComposer = Schema.decodeUnknownResult(workspaceComposerSchema)
const decodeString = Schema.decodeUnknownResult(Schema.String)
const workspaceValueRowSchema = Schema.Struct({ value: Schema.String })
const decodeWorkspaceValueRow = Schema.decodeUnknownResult(workspaceValueRowSchema)

const loadWorkspaceMapEffect = Effect.fnUntraced(function* (
  workspaceStorageDir: string,
): Effect.fn.Return<WorkspaceMapping, Error> {
  const cached = yield* Effect.sync(() =>
    workspaceMapCache && workspaceMapCacheRoot === workspaceStorageDir ? workspaceMapCache : null,
  )
  if (cached) return cached

  const result: WorkspaceMapping = { composerToWorkspace: new Map(), workspaceProjectName: new Map() }
  const entries = yield* scanIo(() => fsPromises.readdir(workspaceStorageDir)).pipe(
    Effect.catch(() => Effect.succeed([] as string[])),
  )

  for (const hashDir of entries) {
    const wsJsonPath = join(workspaceStorageDir, hashDir, 'workspace.json')
    const wsDbPath = join(workspaceStorageDir, hashDir, 'state.vscdb')
    const json = yield* scanIo(() => fsPromises.readFile(wsJsonPath, 'utf-8')).pipe(
      Effect.catch(() => Effect.succeed(null)),
    )
    if (json === null) continue
    const decodedWorkspace = decodeWorkspaceJson(json)
    if (Result.isFailure(decodedWorkspace) || !decodedWorkspace.success.folder) continue
    const folder = decodedWorkspace.success.folder
    const dbExists = yield* Effect.try({
      try: () => existsSync(wsDbPath),
      catch: cause => (cause instanceof Error ? cause : new Error(String(cause), { cause })),
    })
    if (!dbExists) continue

    const rows = yield* Effect.acquireUseRelease(
      openCursorDatabase(wsDbPath).pipe(
        Effect.catchTag('ProviderDatabaseError', error =>
          isSqliteBusyError(error) ? Effect.fail(error) : Effect.succeed(null),
        ),
      ),
      owned =>
        owned
          ? queryCursorRows(
              owned.db,
              "SELECT value FROM ItemTable WHERE key IN ('composer.composerData', 'composer.composerHeaders')",
            ).pipe(
              Effect.catchTag('ProviderDatabaseError', error =>
                isSqliteBusyError(error) ? Effect.fail(error) : Effect.succeed([]),
              ),
            )
          : Effect.succeed([]),
      owned => (owned ? closeCursorDatabase(owned) : Effect.void),
    )

    let added = 0
    for (const value of rows) {
      const decodedRow = decodeWorkspaceValueRow(value)
      if (Result.isFailure(decodedRow)) continue
      const decoded = decodeWorkspaceComposers(decodedRow.success.value)
      if (Result.isFailure(decoded)) continue
      for (const composer of decoded.success.allComposers ?? []) {
        const decodedComposer = decodeWorkspaceComposer(composer)
        if (Result.isFailure(decodedComposer)) continue
        const composerId = decodedComposer.success.composerId
        const decodedId = composerId === undefined ? undefined : decodeString(composerId)
        if (!decodedId || Result.isFailure(decodedId) || !decodedId.success) continue
        result.composerToWorkspace.set(decodedId.success, folder)
        added++
      }
    }
    if (added > 0) result.workspaceProjectName.set(folder, sanitizeWorkspaceUri(folder))
  }

  yield* Effect.sync(() => {
    workspaceMapCache = result
    workspaceMapCacheRoot = workspaceStorageDir
  })
  return result
})

// Key format: `bubbleId:<composerId>:<bubbleUuid>`. A line break in the composer part marks a tool-call row
// (`task-call_x\nfc_y`), which is not a session.
function parseComposerIdFromKey(key: string | undefined): string | null {
  if (!key) return null
  const firstColon = key.indexOf(':')
  if (firstColon < 0) return null
  const secondColon = key.indexOf(':', firstColon + 1)
  if (secondColon < 0) return null
  const candidate = key.slice(firstColon + 1, secondColon)
  if (!candidate) return null
  if (/[\r\n\x00]/.test(candidate)) return null
  return candidate
}

// Private separator that carries the workspace inside source.path.
const WORKSPACE_SEP = '#cursor-ws='

function encodeSourcePath(dbPath: string, workspaceTag: string): string {
  return `${dbPath}${WORKSPACE_SEP}${workspaceTag}`
}

function decodeSourcePath(sourcePath: string): { dbPath: string; workspaceTag: string } {
  const idx = sourcePath.indexOf(WORKSPACE_SEP)
  // A path without a tag means every call in the database.
  if (idx < 0) return { dbPath: sourcePath, workspaceTag: '__all__' }
  return {
    dbPath: sourcePath.slice(0, idx),
    workspaceTag: sourcePath.slice(idx + WORKSPACE_SEP.length),
  }
}

const codeBlocksJsonSchema = Schema.fromJsonString(Schema.Array(Schema.Unknown))
const decodeCodeBlocksJson = Schema.decodeUnknownResult(codeBlocksJsonSchema)
const codeBlockSchema = Schema.Struct({ languageId: Schema.optional(Schema.Unknown) })
const decodeCodeBlock = Schema.decodeUnknownResult(codeBlockSchema)

function extractLanguages(codeBlocksJson: string | null): string[] {
  if (!codeBlocksJson) return []
  const decoded = decodeCodeBlocksJson(codeBlocksJson)
  if (Result.isFailure(decoded)) return []
  const languages = new Set<string>()
  for (const value of decoded.success) {
    const block = decodeCodeBlock(value)
    if (Result.isFailure(block) || block.success.languageId === undefined) continue
    const language = decodeString(block.success.languageId)
    if (Result.isSuccess(language) && language.success && language.success !== 'plaintext') {
      languages.add(language.success)
    }
  }
  return [...languages]
}

function resolveModel(raw: string | null): string {
  if (!raw || raw === 'default') return CURSOR_COST_MODEL
  return raw
}

function modelForDisplay(raw: string | null): string {
  if (!raw || raw === 'default') return 'cursor-auto'
  return raw
}

const BUBBLE_QUERY_BASE = `
  SELECT
    key as bubble_key,
    json_extract(value, '$.tokenCount.inputTokens') as input_tokens,
    json_extract(value, '$.tokenCount.outputTokens') as output_tokens,
    json_extract(value, '$.modelInfo.modelName') as model,
    json_extract(value, '$.createdAt') as created_at,
    json_extract(value, '$.requestId') as request_id,
    CAST(substr(json_extract(value, '$.text'), 1, 500) AS BLOB) as user_text,
    length(json_extract(value, '$.text')) as text_length,
    json_extract(value, '$.type') as bubble_type,
    CAST(json_extract(value, '$.codeBlocks') AS BLOB) as code_blocks
  FROM cursorDiskKV
  WHERE key LIKE 'bubbleId:%'
`

const AGENTKV_QUERY = `
  SELECT
    json_extract(value, '$.role') as role,
    CAST(json_extract(value, '$.content') AS BLOB) as content,
    json_extract(value, '$.providerOptions.cursor.requestId') as request_id,
    json_extract(value, '$.providerOptions.cursor.modelName') as model
  FROM cursorDiskKV
  WHERE key LIKE 'agentKv:blob:%'
    AND hex(substr(value, 1, 1)) = '7B'
  ORDER BY ROWID ASC
`

const USER_MESSAGES_QUERY = `
  SELECT
    key as bubble_key,
    CAST(substr(json_extract(value, '$.text'), 1, 500) AS BLOB) as text
  FROM cursorDiskKV
  WHERE key LIKE 'bubbleId:%'
    AND json_extract(value, '$.type') = 1
    AND (json_extract(value, '$.createdAt') > ? OR json_extract(value, '$.createdAt') IS NULL)
  ORDER BY ROWID ASC
`

// Split so the caller can insert an optional `ROWID >= ?` before the ORDER BY.
const BUBBLE_QUERY_SINCE_HEAD =
  BUBBLE_QUERY_BASE +
  `
    AND json_extract(value, '$.createdAt') IS NOT NULL
    AND json_extract(value, '$.createdAt') > ?`
const BUBBLE_QUERY_SINCE_TAIL = `
  ORDER BY ROWID ASC
`
const BUBBLE_QUERY_SINCE = BUBBLE_QUERY_SINCE_HEAD + BUBBLE_QUERY_SINCE_TAIL

// No date predicate: the caller must see rows past the window to know when to stop paging.
const BUBBLE_QUERY_PAGE = `
  SELECT
    key as bubble_key,
    ROWID as rid,
    json_extract(value, '$.tokenCount.inputTokens') as input_tokens,
    json_extract(value, '$.tokenCount.outputTokens') as output_tokens,
    json_extract(value, '$.modelInfo.modelName') as model,
    json_extract(value, '$.createdAt') as created_at,
    json_extract(value, '$.requestId') as request_id,
    CAST(substr(json_extract(value, '$.text'), 1, 500) AS BLOB) as user_text,
    length(json_extract(value, '$.text')) as text_length,
    json_extract(value, '$.type') as bubble_type,
    CAST(json_extract(value, '$.codeBlocks') AS BLOB) as code_blocks
  FROM cursorDiskKV
  WHERE key LIKE 'bubbleId:%' AND ROWID < ?
  ORDER BY ROWID DESC
  LIMIT ?
`

type UserMsgRow = { bubble_key: string; text: Uint8Array | string }
const userMessageRowSchema = Schema.Struct({
  bubble_key: Schema.String,
  text: Schema.Union([Schema.Uint8Array, Schema.String]),
})
const decodeUserMessageRow = Schema.decodeUnknownResult(userMessageRowSchema)

function decodeUserMessageRows(values: ReadonlyArray<unknown>): { rows: UserMsgRow[]; skipped: number } {
  const rows: UserMsgRow[] = []
  let skipped = 0
  for (const value of values) {
    const decoded = decodeUserMessageRow(value)
    if (Result.isFailure(decoded)) {
      skipped++
      continue
    }
    rows.push(decoded.success)
  }
  return { rows, skipped }
}

// A cursor instead of Array.shift(), which is O(n) per call and took minutes on multi-GB databases.
type UserMessageQueue = {
  messages: string[]
  pos: number
}

function buildUserMessageMap(rows: ReadonlyArray<UserMsgRow>): Map<string, UserMessageQueue> {
  const map = new Map<string, UserMessageQueue>()
  for (const row of rows) {
    const composerId = parseComposerIdFromKey(row.bubble_key)
    if (!composerId || !row.text) continue
    const text = blobToText(row.text)
    const existing = map.get(composerId)
    if (existing) {
      existing.messages.push(text)
    } else {
      map.set(composerId, { messages: [text], pos: 0 })
    }
  }
  return map
}

function takeUserMessage(queues: Map<string, UserMessageQueue>, conversationId: string): string {
  const queue = queues.get(conversationId)
  if (!queue || queue.pos >= queue.messages.length) return ''
  const msg = queue.messages[queue.pos]
  queue.pos += 1
  return msg
}

// Pages from the newest row and stops once a full page is older than the floor. `truncated` is set only when the
// budget really dropped rows in range.
const scanBubblesPagedEffect = Effect.fnUntraced(function* (
  db: SqliteDatabase,
  timeFloor: string,
  budget: number,
): Effect.fn.Return<{ rows: BubbleRow[]; truncated: boolean; skipped: number }, ProviderDatabaseError> {
  const BATCH = 25_000
  const collected: BubbleRow[] = []
  let beforeRowId = Number.MAX_SAFE_INTEGER
  let truncated = false
  let skipped = 0

  paging: while (true) {
    const rawBatch = yield* queryCursorRows(db, BUBBLE_QUERY_PAGE, [beforeRowId, BATCH])
    const decoded = decodeBubbleRows(rawBatch)
    skipped += decoded.skipped
    const batch = decoded.rows
    if (batch.length === 0) break

    for (const row of batch) {
      if (collected.length >= budget) {
        truncated = true
        break paging
      }
      if (row.created_at != null && row.created_at > timeFloor) collected.push(row)
    }

    const oldest = batch[batch.length - 1]
    if (!oldest) break
    beforeRowId = oldest.rid ?? 0
    if (beforeRowId <= 0 || batch.length < BATCH) break
    if (oldest.created_at != null && oldest.created_at <= timeFloor) break
  }

  collected.sort((left, right) => (left.rid ?? 0) - (right.rid ?? 0))
  return { rows: collected, truncated, skipped }
})

// Current builds leave the per-bubble tokenCount at zero, so the context meter is the only input figure on disk. It
// is the latest snapshot, not a sum, so totals stay below Cursor's admin console.
// The key range uses the primary key instead of scanning the table.
const COMPOSER_META_QUERY = `
  SELECT
    substr(key, length('composerData:') + 1) as composer_id,
    json_extract(value, '$.promptTokenBreakdown.totalUsedTokens') as used,
    json_extract(value, '$.contextTokensUsed') as ctx,
    json_extract(value, '$.createdAt') as created_at
  FROM cursorDiskKV
  WHERE key >= 'composerData:' AND key < 'composerData;'
`

type ComposerMeta = { tokens: number; createdAt: number | null }

const composerMetaRowSchema = Schema.Struct({
  composer_id: Schema.String,
  used: Schema.NullOr(Schema.Finite),
  ctx: Schema.NullOr(Schema.Finite),
  created_at: Schema.NullOr(Schema.Finite),
})
const decodeComposerMetaRow = Schema.decodeUnknownResult(composerMetaRowSchema)

function loadComposerMeta(rows: ReadonlyArray<unknown>): { meta: Map<string, ComposerMeta>; skipped: number } {
  const map = new Map<string, ComposerMeta>()
  let skipped = 0
  for (const value of rows) {
    const decoded = decodeComposerMetaRow(value)
    if (Result.isFailure(decoded)) {
      skipped++
      continue
    }
    const row = decoded.success
    const tokens = (row.used || row.ctx) ?? 0
    if (row.composer_id && tokens > 0) map.set(row.composer_id, { tokens, createdAt: row.created_at ?? null })
  }
  return { meta: map, skipped }
}

type AgentStream = {
  tools: string[]
  bash: string[]
  userChars: number
  contextChars: number
  assistantChars: number
  model: string | null
}

function newAgentStream(): AgentStream {
  return { tools: [], bash: [], userChars: 0, contextChars: 0, assistantChars: 0, model: null }
}

// Only text inside blocks counts, so the JSON envelope is not billed as prompt characters.
const contentJsonSchema = Schema.fromJsonString(
  Schema.Union([Schema.Array(Schema.Unknown), Schema.Record(Schema.String, Schema.Unknown)]),
)
const decodeContentJson = Schema.decodeUnknownResult(contentJsonSchema)
const textContentBlockSchema = Schema.Struct({
  text: Schema.optional(Schema.Unknown),
  content: Schema.optional(Schema.Unknown),
})
const decodeTextContentBlock = Schema.decodeUnknownResult(textContentBlockSchema)
const assistantContentJsonSchema = Schema.fromJsonString(Schema.Array(Schema.Unknown))
const decodeAssistantContentJson = Schema.decodeUnknownResult(assistantContentJsonSchema)
const assistantContentBlockSchema = Schema.Struct({
  type: Schema.optional(Schema.Unknown),
  text: Schema.optional(Schema.Unknown),
  toolName: Schema.optional(Schema.Unknown),
  args: Schema.optional(Schema.Unknown),
})
const decodeAssistantContentBlock = Schema.decodeUnknownResult(assistantContentBlockSchema)
const assistantArgsSchema = Schema.Struct({ command: Schema.optional(Schema.Unknown) })
const decodeAssistantArgs = Schema.decodeUnknownResult(assistantArgsSchema)

function contentTextLength(raw: string): number {
  const trimmed = raw.trimStart()
  if (trimmed.startsWith('[') || trimmed.startsWith('{')) {
    const parsed = decodeContentJson(trimmed)
    if (Result.isFailure(parsed)) return raw.length
    const blocks = Array.isArray(parsed.success) ? parsed.success : [parsed.success]
    let length = 0
    for (const value of blocks) {
      const block = decodeTextContentBlock(value)
      if (Result.isFailure(block)) continue
      const text = block.success.text === undefined ? undefined : decodeString(block.success.text)
      if (text && Result.isSuccess(text)) {
        length += text.success.length
        continue
      }
      const content = block.success.content === undefined ? undefined : decodeString(block.success.content)
      if (content && Result.isSuccess(content)) length += content.success.length
    }
    return length
  }
  return raw.length
}

// Blobs are joined to conversations through the bubbles' requestId. Requests without a bubble are real sessions
// (background runs, older builds), so they are kept apart.
function loadAgentStreams(
  rows: ReadonlyArray<unknown>,
  requestToComposer: Map<string, string>,
): { byComposer: Map<string, AgentStream>; unjoined: Map<string, AgentStream>; skipped: number } {
  const byComposer = new Map<string, AgentStream>()
  const unjoined = new Map<string, AgentStream>()
  let skipped = 0

  const bucketFor = (requestId: string): AgentStream => {
    const composer = requestToComposer.get(requestId)
    const map = composer ? byComposer : unjoined
    const key = composer ?? requestId
    const existing = map.get(key)
    if (existing) return existing
    const fresh = newAgentStream()
    map.set(key, fresh)
    return fresh
  }

  // Only the row that opens a turn carries the requestId; later rows inherit it and earlier ones wait for it. A
  // system row closes the request, so nothing leaks into the next conversation.
  let currentRequestId: string | null = null
  let pendingUserChars = 0
  let pendingContextChars = 0
  for (const value of rows) {
    const decodedRow = decodeAgentKvRow(value)
    if (Result.isFailure(decodedRow)) {
      skipped++
      continue
    }
    const row = decodedRow.success
    if (row.request_id) {
      currentRequestId = row.request_id
      if (pendingUserChars > 0 || pendingContextChars > 0) {
        const bucket = bucketFor(currentRequestId)
        bucket.userChars += pendingUserChars
        bucket.contextChars += pendingContextChars
        pendingUserChars = 0
        pendingContextChars = 0
      }
    }
    if (row.model && currentRequestId) {
      const bucket = bucketFor(currentRequestId)
      if (!bucket.model) bucket.model = row.model
    }
    if (!row.content) continue

    if (row.role === 'system') {
      pendingContextChars += contentTextLength(blobToText(row.content))
      currentRequestId = null
      continue
    }
    if (row.role === 'user') {
      const len = contentTextLength(blobToText(row.content))
      if (currentRequestId) bucketFor(currentRequestId).userChars += len
      else pendingUserChars += len
      continue
    }
    if (row.role === 'tool') {
      if (currentRequestId) bucketFor(currentRequestId).contextChars += contentTextLength(blobToText(row.content))
      continue
    }
    if (row.role !== 'assistant' || !currentRequestId) continue

    const content = decodeAssistantContentJson(blobToText(row.content))
    if (Result.isFailure(content)) continue
    const bucket = bucketFor(currentRequestId)
    for (const value of content.success) {
      const decodedBlock = decodeAssistantContentBlock(value)
      if (Result.isFailure(decodedBlock)) continue
      const block = decodedBlock.success
      const text = block.text === undefined ? undefined : decodeString(block.text)
      if (text && Result.isSuccess(text)) bucket.assistantChars += text.success.length
      const type = block.type === undefined ? undefined : decodeString(block.type)
      const toolName = block.toolName === undefined ? undefined : decodeString(block.toolName)
      if (!type || Result.isFailure(type) || type.success !== 'tool-call') continue
      if (!toolName || Result.isFailure(toolName) || !toolName.success) continue
      // Cursor calls its terminal tool 'Shell'; 'Bash' is the shared name.
      bucket.tools.push(toolName.success === 'Shell' ? 'Bash' : toolName.success)
      if (toolName.success === 'Shell' && block.args !== undefined) {
        const args = decodeAssistantArgs(block.args)
        if (Result.isFailure(args) || args.success.command === undefined) continue
        const command = decodeString(args.success.command)
        if (Result.isSuccess(command)) bucket.bash.push(...extractBashCommands(command.success))
      }
    }
  }
  return { byComposer, unjoined, skipped }
}

// One input source per conversation, so they never add up:
// bubbleTokens: real per-bubble counts (older builds), nothing is estimated.
// meter: the context meter, on a single conversation record.
// stream: no meter, estimated from the agent stream, on a single conversation record.
// text: estimated from each bubble's visible text.
type InputSource = 'bubbleTokens' | 'meter' | 'stream' | 'text'

type ComposerScan = {
  hasRealTokens: boolean
  firstBubbleTs: string | null
  assistantTextChars: number
  model: string | null
}

type CursorFacts = {
  readonly bubbles: BubbleRow[]
  readonly composerMeta: ReadonlyArray<unknown>
  readonly agentKv: ReadonlyArray<unknown>
  readonly userMessages: UserMsgRow[]
  readonly skippedRows: number
  readonly truncatedCount: number | null
}

const bubbleCountRowSchema = Schema.Struct({ cnt: Schema.Finite })
const decodeBubbleCountRow = Schema.decodeUnknownResult(bubbleCountRowSchema)

const validateCursorSchema = Effect.fnUntraced(function* (
  db: SqliteDatabase,
): Effect.fn.Return<boolean, ProviderDatabaseError> {
  const result = yield* Effect.result(queryCursorRows(db, 'SELECT 1 FROM cursorDiskKV LIMIT 0'))
  if (Result.isFailure(result)) {
    if (isSqliteBusyError(result.failure)) return yield* Effect.fail(result.failure)
    return false
  }
  return true
})

const readCursorFacts = Effect.fnUntraced(function* (
  db: SqliteDatabase,
  timeFloor: string,
): Effect.fn.Return<CursorFacts, ProviderDatabaseError> {
  const countResult = yield* Effect.result(
    queryCursorRows(db, "SELECT COUNT(*) as cnt FROM cursorDiskKV WHERE key LIKE 'bubbleId:%'"),
  )
  let total = 0
  if (Result.isFailure(countResult)) {
    if (isSqliteBusyError(countResult.failure)) return yield* Effect.fail(countResult.failure)
  } else {
    const count = countResult.success[0] === undefined ? undefined : decodeBubbleCountRow(countResult.success[0])
    if (count && Result.isSuccess(count)) total = count.success.cnt
  }

  const maxBubblesRaw = yield* readOptionalEnv('WATCHTOWER_CURSOR_MAX_BUBBLES')
  const maxBubbles = Number(maxBubblesRaw) || 250_000
  let bubbles: BubbleRow[]
  let skippedRows = 0
  let truncatedCount: number | null = null
  if (total > maxBubbles) {
    const paged = yield* scanBubblesPagedEffect(db, timeFloor, maxBubbles)
    bubbles = paged.rows
    skippedRows += paged.skipped
    if (paged.truncated) truncatedCount = total
  } else {
    const result = yield* Effect.result(queryCursorRows(db, BUBBLE_QUERY_SINCE, [timeFloor]))
    if (Result.isFailure(result)) {
      if (isSqliteBusyError(result.failure)) return yield* Effect.fail(result.failure)
      bubbles = []
    } else {
      const decoded = decodeBubbleRows(result.success)
      bubbles = decoded.rows
      skippedRows += decoded.skipped
    }
  }

  const readOptionalRows = (sql: string, params?: ReadonlyArray<unknown>) =>
    queryCursorRows(db, sql, params).pipe(
      Effect.catchTag('ProviderDatabaseError', error =>
        isSqliteBusyError(error) ? Effect.fail(error) : Effect.succeed([]),
      ),
    )
  const composerMeta = yield* readOptionalRows(COMPOSER_META_QUERY)
  const agentKv = yield* readOptionalRows(AGENTKV_QUERY)
  const rawUserMessages = yield* readOptionalRows(USER_MESSAGES_QUERY, [timeFloor])
  const userMessages = decodeUserMessageRows(rawUserMessages)
  skippedRows += userMessages.skipped

  return {
    bubbles,
    composerMeta,
    agentKv,
    userMessages: userMessages.rows,
    skippedRows,
    truncatedCount,
  }
})

type CursorCandidate = Omit<ParsedProviderCall, 'costUSD'> & { pricingModel: string }

function parseBubbles(
  rows: BubbleRow[],
  composerMetaRows: ReadonlyArray<unknown>,
  agentKvRows: ReadonlyArray<unknown>,
  userMessageRows: ReadonlyArray<UserMsgRow>,
  skippedRows: number,
  truncatedCount: number | null,
  seenKeys: Set<string>,
  agentKvTimestamp: string,
): { calls: CursorCandidate[] } {
  const results: CursorCandidate[] = []
  const composerMetaResult = loadComposerMeta(composerMetaRows)
  const composerMeta = composerMetaResult.meta
  let skipped = skippedRows + composerMetaResult.skipped
  if (truncatedCount !== null) {
    queueLogRecord({
      logEvent: 'scan.file-error',
      level: 'warn',
      fields: { op: 'scan', provider: 'cursor', code: 'scan-truncated', count: truncatedCount },
    })
  }

  const scans = new Map<string, ComposerScan>()
  const requestToComposer = new Map<string, string>()
  for (const row of rows) {
    const cid = parseComposerIdFromKey(row.bubble_key)
    if (!cid) continue
    if (row.request_id) requestToComposer.set(row.request_id, cid)
    let scan = scans.get(cid)
    if (!scan) {
      scan = { hasRealTokens: false, firstBubbleTs: null, assistantTextChars: 0, model: null }
      scans.set(cid, scan)
    }
    if ((row.input_tokens ?? 0) > 0 || (row.output_tokens ?? 0) > 0) scan.hasRealTokens = true
    if (!scan.firstBubbleTs && row.created_at) scan.firstBubbleTs = row.created_at
    if (row.bubble_type !== 1) scan.assistantTextChars += row.text_length ?? 0
    if (!scan.model && row.model) scan.model = row.model
  }

  const agentStreamResult = loadAgentStreams(agentKvRows, requestToComposer)
  const { byComposer: agentStreams, unjoined } = agentStreamResult
  skipped += agentStreamResult.skipped
  const userMessages = buildUserMessageMap(userMessageRows)
  const lastUserMsg = new Map<string, string>()

  const inputSource = (cid: string): InputSource => {
    if (scans.get(cid)?.hasRealTokens) return 'bubbleTokens'
    if (composerMeta.has(cid)) return 'meter'
    const stream = agentStreams.get(cid)
    if ((stream?.userChars ?? 0) + (stream?.contextChars ?? 0) > 0) return 'stream'
    return 'text'
  }

  const emit = (
    call: Omit<
      ParsedProviderCall,
      | 'costUSD'
      | 'provider'
      | 'speed'
      | 'cacheCreationInputTokens'
      | 'cacheReadInputTokens'
      | 'cachedInputTokens'
      | 'reasoningTokens'
      | 'webSearchRequests'
      | 'costIsEstimated'
    > & { pricingModel: string },
  ): void => {
    results.push({
      provider: 'cursor',
      cacheCreationInputTokens: 0,
      cacheReadInputTokens: 0,
      cachedInputTokens: 0,
      reasoningTokens: 0,
      webSearchRequests: 0,
      speed: 'standard',
      // Output is estimated from text and input is a context snapshot, so no Cursor cost is exact.
      costIsEstimated: true,
      ...call,
    })
  }

  const toolsAttached = new Set<string>()
  for (const row of rows) {
    try {
      // The JSON conversationId field is empty in current builds; the row key holds the real id. Null marks rows
      // that are not sessions.
      const conversationId = parseComposerIdFromKey(row.bubble_key)
      if (!conversationId) {
        skipped++
        continue
      }
      const createdAt = row.created_at
      if (!createdAt) continue

      // Even a turn that emits nothing consumes its prompt, so the next reply pairs with the right question.
      if (row.bubble_type === 1) {
        lastUserMsg.set(conversationId, takeUserMessage(userMessages, conversationId))
      }

      let inputTokens = row.input_tokens ?? 0
      let outputTokens = row.output_tokens ?? 0
      if (inputTokens === 0 && outputTokens === 0) {
        const textLen = row.text_length ?? 0
        if (row.bubble_type === 1) {
          // Meter and stream input is emitted once, after this loop.
          if (inputSource(conversationId) === 'text' && textLen > 0) {
            inputTokens = estimateTokensFromChars(textLen)
          }
        } else {
          outputTokens = estimateTokensFromChars(textLen)
        }
        if (inputTokens === 0 && outputTokens === 0) continue
      }

      // Tokens stay out of the key: Cursor updates them in place, and the same bubble would count twice.
      const dedupKey = `cursor:bubble:${row.bubble_key}`
      if (seenKeys.has(dedupKey)) continue
      seenKeys.add(dedupKey)

      // User bubbles carry no model.
      const effectiveModel =
        row.model ?? scans.get(conversationId)?.model ?? agentStreams.get(conversationId)?.model ?? null
      const pricingModel = resolveModel(effectiveModel)
      const userQuestion = lastUserMsg.get(conversationId) ?? ''
      const assistantText = blobToText(row.user_text)
      const userText = (userQuestion + ' ' + assistantText).trim()

      const languages = extractLanguages(blobToText(row.code_blocks))
      const hasCode = languages.length > 0

      // Meter and stream conversations carry their tools on the conversation record below; the others attach them
      // to the first call, so tools count once.
      let agentTurn: AgentStream | undefined
      const source = inputSource(conversationId)
      if ((source === 'text' || source === 'bubbleTokens') && !toolsAttached.has(conversationId)) {
        agentTurn = agentStreams.get(conversationId)
        if (agentTurn) toolsAttached.add(conversationId)
      }

      emit({
        model: modelForDisplay(effectiveModel),
        inputTokens,
        outputTokens,
        pricingModel,
        tools: [...(hasCode ? ['cursor:edit', ...languages.map(l => `lang:${l}`)] : []), ...(agentTurn?.tools ?? [])],
        bashCommands: agentTurn?.bash ?? [],
        timestamp: createdAt,
        deduplicationKey: dedupKey,
        userMessage: userText,
        sessionId: conversationId,
      })
    } catch {
      skipped++
    }
  }

  // Dated at the conversation's start and keyed by composer id, so the credited day never depends on the scan
  // window and repeated parses deduplicate.
  // The meter is the latest context size: later growth stays uncounted rather than counted twice.
  for (const [cid, scan] of scans) {
    const source = inputSource(cid)
    if (source !== 'meter' && source !== 'stream') continue
    const stream = agentStreams.get(cid)
    const meta = composerMeta.get(cid)
    const inputTokens =
      source === 'meter'
        ? (meta?.tokens ?? 0)
        : estimateTokensFromChars((stream?.userChars ?? 0) + (stream?.contextChars ?? 0))
    // The stream's reply text counts only when the bubbles carried none.
    const outputTokens = scan.assistantTextChars > 0 ? 0 : estimateTokensFromChars(stream?.assistantChars ?? 0)
    if (inputTokens === 0 && outputTokens === 0) continue

    const dedupKey = `cursor:composer-input:${cid}`
    if (seenKeys.has(dedupKey)) continue
    seenKeys.add(dedupKey)

    const createdAtMs = meta?.createdAt
    const timestamp =
      typeof createdAtMs === 'number' && createdAtMs > 0 ? new Date(createdAtMs).toISOString() : scan.firstBubbleTs
    if (!timestamp) continue

    const effectiveModel = scan.model ?? stream?.model ?? null
    emit({
      model: modelForDisplay(effectiveModel),
      inputTokens,
      outputTokens,
      pricingModel: resolveModel(effectiveModel),
      tools: stream?.tools ?? [],
      bashCommands: stream?.bash ?? [],
      timestamp,
      deduplicationKey: dedupKey,
      userMessage: '',
      sessionId: cid,
    })
  }

  // agentKv has no timestamps, so these use the database file's mtime.
  for (const [requestId, stream] of unjoined) {
    const inputTokens = estimateTokensFromChars(stream.userChars + stream.contextChars)
    const outputTokens = estimateTokensFromChars(stream.assistantChars)
    if (inputTokens === 0 && outputTokens === 0) continue

    const dedupKey = `cursor:agentKv:${requestId}`
    if (seenKeys.has(dedupKey)) continue
    seenKeys.add(dedupKey)

    emit({
      model: modelForDisplay(stream.model),
      inputTokens,
      outputTokens,
      pricingModel: resolveModel(stream.model),
      tools: stream.tools,
      bashCommands: stream.bash,
      timestamp: agentKvTimestamp,
      deduplicationKey: dedupKey,
      userMessage: '',
      sessionId: requestId,
    })
  }

  if (skipped > 0) {
    queueLogRecord({
      logEvent: 'scan.file-error',
      level: 'warn',
      fields: { op: 'scan', provider: 'cursor', code: 'entries-unreadable', count: skipped },
    })
  }

  return { calls: results }
}

const decodeCachedCalls = Schema.decodeUnknownResult(Schema.Array(parsedProviderCallSchema))

function matchesWorkspaceFilter(
  sessionId: string,
  composers: Set<string> | null,
  mode: 'include' | 'exclude',
): boolean {
  if (composers === null) return true
  const included = composers.has(sessionId)
  return mode === 'include' ? included : !included
}

function filterWorkspaceCalls<T extends Pick<ParsedProviderCall, 'sessionId'>>(
  calls: ReadonlyArray<T>,
  composers: Set<string> | null,
  mode: 'include' | 'exclude',
): T[] {
  return calls.filter(call => matchesWorkspaceFilter(call.sessionId, composers, mode))
}

function emitCursorCalls(
  calls: ReadonlyArray<ParsedProviderCall>,
  seenKeys: Set<string>,
  workspacePath: string | undefined,
): Stream.Stream<ParsedProviderCall, Error> {
  return Stream.fromIterable(calls).pipe(
    Stream.mapEffect(call =>
      Effect.sync(() => {
        if (seenKeys.has(call.deduplicationKey)) return Result.fail(undefined)
        seenKeys.add(call.deduplicationKey)
        return Result.succeed(attachWorkspacePaths(call, workspacePath))
      }),
    ),
    Stream.filterMap(value => value),
  )
}

function createParser(
  source: SessionSource,
  seenKeys: Set<string>,
  dateRange: DateRange | undefined,
  paths: AppPaths | undefined,
  pricing = captureScanPricing(paths),
): SessionParser<FileSystem.FileSystem | AppConfig> {
  const { dbPath, workspaceTag } = decodeSourcePath(source.path)
  const workspacePath = workspaceFsPath(workspaceTag)

  const parseStream: SessionParser<FileSystem.FileSystem | AppConfig>['parseStream'] = () =>
    Stream.scoped(
      Stream.unwrap(
        Effect.gen(function* () {
          const timeFloor = getCursorTimeFloor(dateRange, new Date(yield* Clock.currentTimeMillis))
          if (!isSqliteAvailable()) {
            reportProviderIssue('cursor', 'sqlite-unavailable')
            return Stream.empty
          }

          const workspaceMap =
            workspaceTag === '__all__' ? null : yield* loadWorkspaceMapEffect(getCursorWorkspaceStorageDir(dbPath))
          const { composers: composerFilter, mode: filterMode } = getComposerFilter(workspaceTag, workspaceMap)

          const cachedUnknown = yield* readCachedResultsEffect(dbPath, timeFloor)
          const cached = cachedUnknown === null ? null : decodeCachedCalls(cachedUnknown)
          if (cached !== null && Result.isSuccess(cached)) {
            return emitCursorCalls(
              filterWorkspaceCalls(cached.success, composerFilter, filterMode),
              seenKeys,
              workspacePath,
            )
          }

          const acquired = yield* sqlite.acquire(dbPath).pipe(
            Effect.catchTag('ProviderDatabaseError', error => {
              if (isSqliteBusyError(error)) return Effect.fail(error)
              reportProviderIssue('cursor', fileErrorCode(error.cause, 'db-open-failed'))
              return Effect.succeed(null)
            }),
          )
          if (!acquired) return Stream.empty

          const valid = yield* validateCursorSchema(acquired.db)
          if (!valid) {
            reportProviderIssue('cursor', 'format-unrecognized')
            return Stream.fromEffectDrain(closeCursorDatabase(acquired))
          }

          const localSeen = new Set<string>()
          const agentKvTimestamp = yield* Effect.try({
            try: () => {
              try {
                return new Date(statSync(dbPath).mtimeMs).toISOString()
              } catch {
                return new Date().toISOString()
              }
            },
            catch: cause => sqlite.error('read', cause),
          })
          const facts = yield* readCursorFacts(acquired.db, timeFloor)
          const extracted = parseBubbles(
            facts.bubbles,
            facts.composerMeta,
            facts.agentKv,
            facts.userMessages,
            facts.skippedRows,
            facts.truncatedCount,
            localSeen,
            agentKvTimestamp,
          ).calls
          // Closed before pricing, which runs lazily as the stream is consumed.
          yield* closeCursorDatabase(acquired)

          const cacheCalls: ParsedProviderCall[] = []
          const neutralCalls = Stream.fromIterable(extracted).pipe(
            Stream.mapEffect(candidate =>
              Effect.sync(() => {
                const { pricingModel, ...call } = candidate
                const pricedCall: ParsedProviderCall = {
                  ...call,
                  costUSD: pricing.calculateCost(pricingModel, call.inputTokens, call.outputTokens, 0, 0, 0),
                }
                cacheCalls.push(pricedCall)
                return pricedCall
              }),
            ),
          )
          const publicCalls = neutralCalls.pipe(
            Stream.filter(call => matchesWorkspaceFilter(call.sessionId, composerFilter, filterMode)),
            Stream.mapEffect(call =>
              Effect.sync(() => {
                if (seenKeys.has(call.deduplicationKey)) return Result.fail(undefined)
                seenKeys.add(call.deduplicationKey)
                return Result.succeed(attachWorkspacePaths(call, workspacePath))
              }),
            ),
            Stream.filterMap(value => value),
          )
          return Stream.concat(
            publicCalls,
            Stream.fromEffectDrain(
              Effect.flatMap(resolveAppPaths(paths), resolved =>
                writeCachedResultsEffect(dbPath, cacheCalls, timeFloor, resolved.suppressCacheWrites),
              ),
            ),
          )
        }),
      ),
    )

  return {
    parseStream,
  }
}

const discoverCursorSessionsEffect = Effect.fn('discoverCursorSessions')(function* (
  dbPathOverride?: string,
): Effect.fn.Return<SessionSource[], Error> {
  if (!isSqliteAvailable()) return []
  const dbPath = dbPathOverride ?? getCursorDbPath()
  const exists = yield* Effect.try({
    try: () => existsSync(dbPath),
    catch: cause => (cause instanceof Error ? cause : new Error(String(cause), { cause })),
  })
  if (!exists) return []

  const wsMap = yield* loadWorkspaceMapEffect(getCursorWorkspaceStorageDir(dbPath))
  const sources: SessionSource[] = []
  for (const [folder, project] of wsMap.workspaceProjectName) {
    const workspacePath = workspaceFsPath(folder)
    sources.push({
      path: encodeSourcePath(dbPath, folder),
      project,
      provider: 'cursor',
      ...(workspacePath ? { workingDirectory: workspacePath } : {}),
    })
  }
  sources.push({ path: encodeSourcePath(dbPath, ORPHAN_TAG), project: ORPHAN_PROJECT, provider: 'cursor' })
  return sources
})

export function createCursorProvider(
  dbPathOverride?: string,
  paths?: AppPaths,
): Provider<FileSystem.FileSystem | AppConfig> {
  return {
    name: 'cursor',
    displayName: 'Cursor',

    modelDisplayName(model: string): string {
      return modelDisplayNames[model] ?? model
    },

    toolDisplayName(rawTool: string): string {
      return rawTool
    },

    discoverSessionsEffect: () => discoverCursorSessionsEffect(dbPathOverride),

    createSessionParser(
      source: SessionSource,
      seenKeys: Set<string>,
      dateRange?: DateRange,
      context?: ProviderScanContext,
    ): SessionParser<FileSystem.FileSystem | AppConfig> {
      return createParser(source, seenKeys, dateRange, paths, context?.pricing ?? captureScanPricing(paths))
    },
  }
}

export const cursor = createCursorProvider()
