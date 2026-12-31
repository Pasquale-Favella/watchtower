import { BASH_TOOLS, classifyTurn, EDIT_TOOLS } from '@watchtower/core/analytics/detectors/classifier'
import type {
  ApiUsageIteration,
  AssistantMessageContent,
  ClassifiedTurn,
  ContentBlock,
  DateRange,
  JournalEntry,
  ParsedApiCall,
  ParsedTurn,
  ProjectSummary,
  SessionSourceMetadata,
  SessionSummary,
  TokenUsage,
  ToolCall,
  ToolUseBlock,
} from '@watchtower/core/domain/observations/types'
import type { ScanPricing } from '@watchtower/core/domain/pricing/scan-pricing'
import { billableOutputTokens } from '@watchtower/core/ingestion/normalization/billable-output'
import {
  buildSpawnPrSets,
  extractPrUrlsFromProviderCall,
  extractPrUrlsFromText,
  isAbsoluteProjectPath,
  normalizeProjectPathKey,
  projectNameFromPath,
} from '@watchtower/core/ingestion/normalization/parser-calculations'
import { extractBashCommands } from '@watchtower/core/ingestion/parsers/bash-utils'
import { normalizeContentBlocks } from '@watchtower/core/ingestion/parsers/content-utils'
import { catchUnlessScanAborted, isScanAbortedError } from '@watchtower/core/ingestion/reconciliation/scan-control'
import { parseOrSkip, type UnparsedTally } from '@watchtower/shared/schemas/extract'
import { parsedProviderCallSchema } from '@watchtower/shared/schemas/providers'
import * as Cause from 'effect/Cause'
import * as Clock from 'effect/Clock'
import * as Effect from 'effect/Effect'
import * as FileSystem from 'effect/FileSystem'
import * as Schema from 'effect/Schema'
import * as Stream from 'effect/Stream'
import { existsSync } from 'fs'
import { lstat, readdir, readFile } from 'fs/promises'
import { basename, dirname, join, resolve, sep } from 'path'

import { AppConfig } from '../config/app-config.js'
import { type AppPaths, overrideFor } from '../config/environment.js'
import { captureScanPricing, getProxyPathsConfigHash, getShortModelName, isProxiedPath } from '../pricing/models.js'
import {
  antigravityCascadeIdFromPath,
  flushAntigravityCacheEffect,
  shouldReparseAntigravitySource,
} from '../provider-adapters/antigravity.js'
import { getDesktopSessionsDirs } from '../provider-adapters/claude.js'
import { createDevinScanReads, DevinScanReads } from '../provider-adapters/devin.js'
import { discoverAllSessionsEffect, getProviderEffect, type ScanProviderServices } from '../provider-adapters/index.js'
import { createKiroScanReads, KiroScanReads } from '../provider-adapters/kiro.js'
import { createQuickdeskScanData, QuickdeskScanReads } from '../provider-adapters/quickdesk.js'
import type {
  DiscoverableProvider,
  ParsedProviderCall,
  Provider,
  ProviderScanContext,
  ProviderScanServices,
  SessionSource,
} from '../provider-adapters/types.js'
import { fetchVercelGatewayReportEffect } from '../provider-adapters/vercel-gateway.js'
import { coordinateCacheRefreshEffect } from './cache-refresh-coordinator.js'
import type { RefreshLockHandle } from './cache-refresh-lock.js'
import { flushCodexCacheEffect } from './codex-cache.js'
import { HttpFetch } from './fetch-utils.js'
import { logFileName, queueLogRecord } from './file-errors.js'
import { readSessionLinesStream } from './fs-utils.js'
import { BASH_COMMAND_CAP, MAX_ADDED_NAMES, MAX_TOOL_BLOCKS, parseJsonlLine, USER_TEXT_CAP } from './jsonl-parser.js'
import { makeYieldPoint } from './scan-io.js'
import {
  beginColdHydrationEffect,
  type CachedCall,
  type CachedFile,
  type CachedTurn,
  cleanupOrphanedTempFilesEffect,
  computeEnvFingerprint,
  DURABLE_PROVIDER_NAMES,
  type FileFingerprint,
  fingerprintFileEffect,
  isCacheComplete,
  loadCacheEffect,
  type ProviderSection,
  reconcileFile,
  saveCacheEffect,
  sectionNeedsPrEvidenceReparse,
  type SessionCache,
} from './session-cache.js'
import { resolveSubagentAttribution, sessionIdentity } from './sessions-report.js'
import { isSqliteBusyError } from './sqlite.js'

export type { ScanDelta, ScanDeltaVerdict } from '@watchtower/shared/schemas/scan'
import type { ScanDelta, ScanDeltaVerdict } from '@watchtower/shared/schemas/scan'

export type { DeltaHandler } from '@watchtower/core/ports/ingestion'
import type { DeltaHandler } from '@watchtower/core/ports/ingestion'

function isSessionProvider(
  provider: DiscoverableProvider<ScanProviderServices>,
): provider is Provider<ScanProviderServices> {
  return 'createSessionParser' in provider
}

function parserError(cause: unknown): Error {
  return cause instanceof Error ? cause : new Error(String(cause), { cause })
}

/** These calls have no cancellable API: they must settle before the scan releases its resources. */
function parserFileIo<A>(operation: () => Promise<A>): Effect.Effect<A, Error> {
  return Effect.uninterruptible(Effect.tryPromise({ try: operation, catch: parserError }))
}

/**
 * One file's failure must not abort the scan: the file stays out of the ledger and is retried by a later scan.
 * Cancellation is never swallowed.
 */
function safeEmitDeltaEffect(onDelta: DeltaHandler, delta: ScanDelta): Effect.Effect<void, Error> {
  return Effect.suspend(() => onDelta(delta)).pipe(
    catchUnlessScanAborted(() => Effect.sync(() => warnProviderPortFailure(delta.provider, delta.filePath))),
  )
}

const portFailureWarned = new Set<string>()

/**
 * Once per file, so a permanent failure does not flood the log. Basename and code only: full paths never leave the
 * worker.
 */
function warnProviderPortFailure(providerName: string, sourcePath: string): void {
  const key = `${providerName}:${sourcePath}`
  if (portFailureWarned.has(key)) return
  portFailureWarned.add(key)
  queueLogRecord({
    logEvent: 'scan.file-error',
    level: 'warn',
    fields: { op: 'scan', provider: providerName, file: logFileName(sourcePath), code: 'port-failed' },
  })
}

// Whether a path is absolute is judged on the current platform: a path recorded on another OS cannot be walked here
// and passes through untouched.
export function claudeSlugFallbackPath(dirName: string): string {
  // A dash may be a path separator or part of a name, so without a cwd the slug is kept whole.
  return dirName
}

/**
 * Callers fold linked worktrees first. Without a known directory the key is a per-provider orphan bucket, never
 * empty or a session id.
 */
// A Cowork cwd must not become the project key: it is either a per-session outputs/ folder or a path inside a
// container (/sessions/<name>), which only the transcript's location reveals.
function isCoworkSession(cwd: string, filePath: string, paths: AppPaths): boolean {
  const resolvedCwd = resolve(cwd)
  const resolvedFilePath = resolve(filePath)
  return getDesktopSessionsDirs(paths).some(base => {
    const resolvedBase = resolve(base)
    const inBase = (p: string) => p.startsWith(resolvedBase + sep) || p.startsWith(resolvedBase + '/')
    return inBase(resolvedCwd) || inBase(resolvedFilePath)
  })
}

const resolveCanonicalProjectPathEffect = Effect.fnUntraced(function* (
  cwd: string,
): Effect.fn.Return<{ path: string; isWorktree: boolean }, Error> {
  const trimmed = cwd.trim()
  if (!trimmed) return { path: cwd, isWorktree: false }

  // Linked worktrees have a `.git` file, ordinary repos a `.git` directory: only the former folds into the main
  // repo.
  if (!isAbsoluteProjectPath(trimmed)) return { path: cwd, isWorktree: false }

  let dir = trimmed
  while (true) {
    const gitEntry = join(dir, '.git')
    const entryStat = yield* parserFileIo(() => lstat(gitEntry)).pipe(Effect.catch(() => Effect.succeed(null)))
    if (entryStat?.isDirectory()) {
      return { path: dir === trimmed ? dir : cwd, isWorktree: false }
    }
    if (entryStat?.isFile()) {
      const gitFile = yield* parserFileIo(() => readFile(gitEntry, 'utf-8')).pipe(
        Effect.catch(() => Effect.succeed(null)),
      )
      if (gitFile === null) return { path: dir === trimmed ? dir : cwd, isWorktree: false }
      const match = gitFile.match(/^gitdir:\s*(.+?)\s*$/m)
      if (!match?.[1]) return { path: dir === trimmed ? dir : cwd, isWorktree: false }
      const gitDir = resolve(dir, match[1])
      const normalizedGitDir = gitDir.replace(/\\/g, '/')
      const worktreeMarker = '/.git/worktrees/'
      const markerIndex = normalizedGitDir.lastIndexOf(worktreeMarker)
      if (markerIndex === -1) return { path: dir === trimmed ? dir : cwd, isWorktree: false }
      return { path: normalizedGitDir.slice(0, markerIndex), isWorktree: true }
    }
    const parent = dirname(dir)
    if (parent === dir) return { path: cwd, isWorktree: false }
    dir = parent
  }
})

export function compactEntry(raw: JournalEntry): JournalEntry {
  const entry: JournalEntry = { type: raw.type }

  if (raw.timestamp !== undefined) entry.timestamp = raw.timestamp
  if (raw.sessionId !== undefined) entry.sessionId = raw.sessionId
  if (raw.cwd !== undefined) entry.cwd = raw.cwd
  if (typeof raw.gitBranch === 'string' && raw.gitBranch) entry.gitBranch = raw.gitBranch
  // Only `pr-link` entries carry `prUrl`.
  if (raw.type === 'pr-link') {
    const prUrl = (raw as Record<string, unknown>)['prUrl']
    if (typeof prUrl === 'string' && prUrl) (entry as Record<string, unknown>)['prUrl'] = prUrl
  }
  // Compaction drops these bodies, so their PR URLs are collected first; `gh pr create` output is the most common
  // source.
  if (raw.type === 'user' || raw.type === 'assistant') {
    const prUrls = collectPrUrlsFromEntry(raw)
    if (prUrls.length > 0) (entry as Record<string, unknown>)['prUrls'] = prUrls
  }

  const att = (raw as Record<string, unknown>)['attachment']
  if (att && typeof att === 'object') {
    const a = att as Record<string, unknown>
    if (a['type'] === 'deferred_tools_delta' && Array.isArray(a['addedNames'])) {
      const names: string[] = []
      for (let i = 0; i < Math.min(a['addedNames'].length, MAX_ADDED_NAMES); i++) {
        const n = a['addedNames'][i]
        if (typeof n === 'string') names.push(n)
      }
      ;(entry as Record<string, unknown>)['attachment'] = { type: 'deferred_tools_delta', addedNames: names }
    }
  }

  if (!raw.message) return entry

  if (raw.message.role === 'user') {
    const content = raw.message.content
    if (typeof content === 'string') {
      entry.message = { role: 'user', content: content.slice(0, USER_TEXT_CAP) }
    } else if (Array.isArray(content)) {
      let remaining = USER_TEXT_CAP
      const blocks: { type: 'text'; text: string }[] = []
      for (const b of content) {
        if (remaining <= 0) break
        if (!b || typeof b !== 'object' || b.type !== 'text') continue
        const text = (b as { text?: unknown }).text
        if (typeof text !== 'string') continue
        const sliced = text.slice(0, remaining)
        blocks.push({ type: 'text', text: sliced })
        remaining -= sliced.length
      }
      entry.message = { role: 'user', content: blocks }
    }
    return entry
  }

  const msg = raw.message as AssistantMessageContent
  if (!msg.usage || !msg.model) return entry

  const rawContent = msg.content
  const contentArr = Array.isArray(rawContent) ? rawContent : []
  const toolBlocks = contentArr.filter(
    (b): b is ToolUseBlock => b != null && typeof b === 'object' && b.type === 'tool_use',
  )
  const compactContent: ContentBlock[] = toolBlocks.slice(0, MAX_TOOL_BLOCKS).map(tb => {
    const input: Record<string, unknown> = {}
    if (tb.name === 'Skill') {
      const ri = (tb.input ?? {}) as Record<string, unknown>
      if (typeof ri['skill'] === 'string') input['skill'] = (ri['skill'] as string).slice(0, 200)
      if (typeof ri['name'] === 'string') input['name'] = (ri['name'] as string).slice(0, 200)
    } else if (tb.name === 'Read' || tb.name === 'FileReadTool' || EDIT_TOOLS.has(tb.name)) {
      const ri = (tb.input ?? {}) as Record<string, unknown>
      if (typeof ri['file_path'] === 'string')
        input['file_path'] = (ri['file_path'] as string).slice(0, BASH_COMMAND_CAP)
    } else if (tb.name === 'Agent' || tb.name === 'Task') {
      const ri = (tb.input ?? {}) as Record<string, unknown>
      if (typeof ri['subagent_type'] === 'string')
        input['subagent_type'] = (ri['subagent_type'] as string).slice(0, 200)
    } else if (BASH_TOOLS.has(tb.name)) {
      const ri = (tb.input ?? {}) as Record<string, unknown>
      if (typeof ri['command'] === 'string') {
        input['command'] = (ri['command'] as string).slice(0, BASH_COMMAND_CAP)
      }
    }
    return { type: 'tool_use' as const, id: tb.id ?? '', name: tb.name, input }
  })

  const u = msg.usage
  const compactUsage: AssistantMessageContent['usage'] = {
    input_tokens: u.input_tokens,
    output_tokens: u.output_tokens,
  }
  if (u.cache_creation_input_tokens) compactUsage.cache_creation_input_tokens = u.cache_creation_input_tokens
  if (u.cache_creation) {
    compactUsage.cache_creation = {
      ...(u.cache_creation.ephemeral_5m_input_tokens
        ? { ephemeral_5m_input_tokens: u.cache_creation.ephemeral_5m_input_tokens }
        : {}),
      ...(u.cache_creation.ephemeral_1h_input_tokens
        ? { ephemeral_1h_input_tokens: u.cache_creation.ephemeral_1h_input_tokens }
        : {}),
    }
  }
  if (u.cache_read_input_tokens) compactUsage.cache_read_input_tokens = u.cache_read_input_tokens
  if (u.server_tool_use) {
    compactUsage.server_tool_use = {
      ...(u.server_tool_use.web_search_requests ? { web_search_requests: u.server_tool_use.web_search_requests } : {}),
      ...(u.server_tool_use.web_fetch_requests ? { web_fetch_requests: u.server_tool_use.web_fetch_requests } : {}),
    }
  }
  if (u.speed) compactUsage.speed = u.speed
  // Only advisor iterations are kept: their spend is not in the top-level usage. `fallback_message` iterations are
  // not accounted for.
  if (Array.isArray(u.iterations)) {
    const advisorIterations = u.iterations
      .filter((it): it is ApiUsageIteration => !!it && it.type === 'advisor_message')
      .map(it => {
        const compact: ApiUsageIteration = { type: 'advisor_message' }
        if (typeof it.model === 'string') compact.model = it.model
        if (it.input_tokens) compact.input_tokens = it.input_tokens
        if (it.output_tokens) compact.output_tokens = it.output_tokens
        if (it.cache_creation_input_tokens) compact.cache_creation_input_tokens = it.cache_creation_input_tokens
        if (it.cache_read_input_tokens) compact.cache_read_input_tokens = it.cache_read_input_tokens
        if (it.cache_creation) {
          compact.cache_creation = {
            ...(it.cache_creation.ephemeral_5m_input_tokens
              ? { ephemeral_5m_input_tokens: it.cache_creation.ephemeral_5m_input_tokens }
              : {}),
            ...(it.cache_creation.ephemeral_1h_input_tokens
              ? { ephemeral_1h_input_tokens: it.cache_creation.ephemeral_1h_input_tokens }
              : {}),
          }
        }
        if (it.server_tool_use?.web_search_requests)
          compact.server_tool_use = { web_search_requests: it.server_tool_use.web_search_requests }
        if (it.speed) compact.speed = it.speed
        return compact
      })
    if (advisorIterations.length > 0) compactUsage.iterations = advisorIterations
  }

  entry.message = {
    type: 'message',
    role: 'assistant',
    model: msg.model,
    usage: compactUsage,
    content: compactContent,
    ...(msg.id ? { id: msg.id } : {}),
  }

  return entry
}

function extractToolNames(content: ContentBlock[]): string[] {
  return content.filter((b): b is ToolUseBlock => b.type === 'tool_use').map(b => b.name)
}

function extractMcpTools(tools: string[]): string[] {
  return tools.filter(t => t.startsWith('mcp__'))
}

function extractSkillNames(content: ContentBlock[]): string[] {
  return content
    .filter((b): b is ToolUseBlock => b.type === 'tool_use' && b.name === 'Skill')
    .map(b => {
      const input = (b.input ?? {}) as Record<string, unknown>
      const raw = input['skill'] ?? input['name']
      return typeof raw === 'string' ? raw.trim() : ''
    })
    .filter(name => name.length > 0)
}

function extractSubagentTypes(content: ContentBlock[]): string[] {
  return content
    .filter((b): b is ToolUseBlock => b.type === 'tool_use' && (b.name === 'Agent' || b.name === 'Task'))
    .map(b => {
      const input = (b.input ?? {}) as Record<string, unknown>
      const raw = input['subagent_type']
      return typeof raw === 'string' ? raw.trim() : ''
    })
    .filter(name => name.length > 0)
}

function extractCoreTools(tools: string[]): string[] {
  return tools.filter(t => !t.startsWith('mcp__'))
}

function extractBashCommandsFromContent(content: ContentBlock[]): string[] {
  return content
    .filter((b): b is ToolUseBlock => b.type === 'tool_use' && BASH_TOOLS.has((b as ToolUseBlock).name))
    .flatMap(b => {
      const command = (b.input as Record<string, unknown>)?.command
      return typeof command === 'string' ? extractBashCommands(command) : []
    })
}

function getUserMessageText(entry: JournalEntry): string {
  if (!entry.message || entry.message.role !== 'user') return ''
  const content = entry.message.content
  if (typeof content === 'string') return content
  if (Array.isArray(content)) {
    return content
      .filter((b): b is { type: 'text'; text: string } => b.type === 'text')
      .map(b => b.text)
      .join(' ')
  }
  return ''
}

// Characters per text surface: tool results can be huge, and PR links appear early.
const PR_SCAN_CAP = 20_000

function toolResultTextOf(block: Record<string, unknown>): string {
  const content = block['content']
  if (typeof content === 'string') return content
  if (Array.isArray(content)) {
    const parts: string[] = []
    for (const b of content) {
      if (!b || typeof b !== 'object') continue
      const text = (b as Record<string, unknown>)['text']
      if (typeof text === 'string') parts.push(text)
    }
    return parts.join('\n')
  }
  return ''
}

export function collectPrUrlsFromEntry(entry: JournalEntry): string[] {
  const parts: string[] = []
  const push = (s: string | undefined): void => {
    if (typeof s === 'string' && s) parts.push(s.length > PR_SCAN_CAP ? s.slice(0, PR_SCAN_CAP) : s)
  }
  push(getUserMessageText(entry))
  const msg = entry.message
  if (msg && typeof msg === 'object' && Array.isArray((msg as { content?: unknown }).content)) {
    const content = (msg as { content?: unknown }).content as unknown[]
    const isUser = (msg as { role?: unknown }).role === 'user'
    for (const b of content) {
      if (!b || typeof b !== 'object') continue
      const bb = b as Record<string, unknown>
      if (bb['type'] === 'text' && typeof bb['text'] === 'string') push(bb['text'] as string)
      else if (isUser && bb['type'] === 'tool_result') push(toolResultTextOf(bb))
      else if (!isUser && bb['type'] === 'tool_use') {
        const input = bb['input']
        if (input && typeof input === 'object') {
          try {
            push(JSON.stringify(input).slice(0, 4000))
          } catch {
            /* unstringifiable input */
          }
        }
      }
    }
  }
  const tur = (entry as Record<string, unknown>)['toolUseResult']
  if (typeof tur === 'string') push(tur)
  else if (tur && typeof tur === 'object') {
    try {
      push(JSON.stringify(tur).slice(0, PR_SCAN_CAP))
    } catch {
      /* unstringifiable result */
    }
  }
  if (parts.length === 0) return []
  return extractPrUrlsFromText(parts.join('\n'))
}

function unionStashedPrUrls(entry: JournalEntry, current: string[]): string[] {
  const stashed = (entry as Record<string, unknown>)['prUrls']
  if (!Array.isArray(stashed)) return current
  let changed = false
  for (const u of stashed) {
    if (typeof u === 'string' && u && !current.includes(u)) {
      current.push(u)
      changed = true
    }
  }
  if (changed) current.sort()
  return current
}

function getMessageId(entry: JournalEntry): string | null {
  if (entry.type !== 'assistant') return null
  const msg = entry.message as AssistantMessageContent | undefined
  return msg?.id ?? null
}

export function safeNumber(value: unknown): number {
  return typeof value === 'number' && Number.isFinite(value) && value > 0 ? value : 0
}

export function isPositiveNumber(value: unknown): value is number {
  return typeof value === 'number' && Number.isFinite(value) && value > 0
}

function extractClaudeCacheCreation(usage: {
  cache_creation_input_tokens?: number
  cache_creation?: { ephemeral_5m_input_tokens?: number; ephemeral_1h_input_tokens?: number }
}): { totalTokens: number; oneHourTokens: number } {
  const legacyTotal = safeNumber(usage.cache_creation_input_tokens)
  const cacheCreation = usage.cache_creation
  const fiveMinuteTokens = safeNumber(cacheCreation?.ephemeral_5m_input_tokens)
  const oneHourTokens = safeNumber(cacheCreation?.ephemeral_1h_input_tokens)
  const splitTotal = fiveMinuteTokens + oneHourTokens

  if (splitTotal === 0) return { totalTokens: legacyTotal, oneHourTokens: 0 }

  // Valid usage reports both totals as equal; the larger one survives a malformed partial split.
  const totalTokens = Math.max(legacyTotal, splitTotal)
  return {
    totalTokens,
    oneHourTokens: Math.min(oneHourTokens, totalTokens),
  }
}

// A mapped local model costs $0 and records the baseline cost as `savingsUSD`.
function applyLocalModelSavings(call: ParsedApiCall, pricing: ScanPricing): ParsedApiCall {
  const u = call.usage
  const savings = pricing.calculateLocalModelSavings(
    call.model,
    u.inputTokens,
    u.outputTokens,
    u.cacheCreationInputTokens,
    u.cacheReadInputTokens,
    u.webSearchRequests,
    call.speed,
    call.cacheCreationOneHourTokens ?? 0,
  )
  if (!savings) return call
  return {
    ...call,
    costUSD: 0,
    savingsUSD: savings.savingsUSD,
    savingsBaselineModel: savings.baselineModel,
    isLocalSavings: true,
  }
}

// Keyed by tool_use_id. Built before compaction drops `toolUseResult` and `is_error`.
export type ToolResultMeta = {
  locAdded: number
  locRemoved: number
  interrupted: boolean
  userModified: boolean
  isError: boolean
}

// `parentUuid` is not a session link: it points to an entry in the same file.
export type SessionMeta = {
  title?: string
  prLinks: string[]
  isSidechain: boolean
  // For a sidechain: the session that spawned it.
  parentSessionId?: string
  // agentId -> id of the `Agent`/`Task` tool_use that spawned it. The first value wins.
  agentSpawnLinks: Record<string, string>
  // Agents this session spawned whose exact tool_use could not be paired; a late child can still fold through the
  // grace window.
  ambiguousSpawnAgentIds: string[]
}

export function emptySessionMeta(): SessionMeta {
  return { prLinks: [], isSidechain: false, agentSpawnLinks: {}, ambiguousSpawnAgentIds: [] }
}

// Counts only: patch text is never stored.
export function countStructuredPatchLoc(patch: unknown): { added: number; removed: number } {
  let added = 0
  let removed = 0
  if (!Array.isArray(patch)) return { added, removed }
  for (const hunk of patch) {
    const lines = (hunk as { lines?: unknown } | null)?.lines
    if (!Array.isArray(lines)) continue
    for (const line of lines) {
      if (typeof line !== 'string') continue
      if (line.startsWith('+')) added++
      else if (line.startsWith('-')) removed++
    }
  }
  return { added, removed }
}

// Must run on the raw entry, before compactEntry drops the fields. Very large lines, parsed as buffers, already
// lack `toolUseResult`.
export function collectToolResultMeta(entry: JournalEntry, map: Map<string, ToolResultMeta>): void {
  if (entry.type !== 'user') return
  const msg = entry.message
  const content = msg && typeof msg === 'object' ? (msg as { content?: unknown }).content : undefined
  if (!Array.isArray(content)) return
  const tur = (entry as Record<string, unknown>)['toolUseResult']
  const turObj = tur && typeof tur === 'object' ? (tur as Record<string, unknown>) : undefined
  const loc = countStructuredPatchLoc(turObj?.['structuredPatch'])
  const interrupted = turObj?.['interrupted'] === true
  const userModified = turObj?.['userModified'] === true
  for (const b of content) {
    if (!b || typeof b !== 'object' || (b as { type?: unknown }).type !== 'tool_result') continue
    const id = (b as { tool_use_id?: unknown }).tool_use_id
    if (typeof id !== 'string' || !id) continue
    const isError = (b as { is_error?: unknown }).is_error === true
    map.set(id, { locAdded: loc.added, locRemoved: loc.removed, interrupted, userModified, isError })
  }
}

// Same form as the URLs found in text, so one pull request never gets two rows.
function prLinkEntryUrls(entry: JournalEntry): string[] {
  const url = (entry as Record<string, unknown>)['prUrl']
  if (typeof url !== 'string' || !url) return []
  const extracted = extractPrUrlsFromText(url)
  return extracted.length > 0 ? extracted : [url]
}

// The last `ai-title` wins, because Claude refines the title during the session.
export function collectSessionMeta(entry: JournalEntry, meta: SessionMeta): void {
  if (entry.type === 'ai-title') {
    const t = (entry as Record<string, unknown>)['aiTitle']
    if (typeof t === 'string' && t.trim()) meta.title = t.trim().slice(0, 200)
  } else if (entry.type === 'pr-link') {
    for (const url of prLinkEntryUrls(entry)) {
      if (!meta.prLinks.includes(url)) meta.prLinks.push(url)
    }
  } else if (entry.type === 'user' || entry.type === 'assistant') {
    for (const url of collectPrUrlsFromEntry(entry)) {
      if (!meta.prLinks.includes(url)) meta.prLinks.push(url)
    }
  }
  if (entry.isSidechain === true) {
    meta.isSidechain = true
    // In a sidechain entry `sessionId` is the parent session's id.
    const sid = (entry as Record<string, unknown>)['sessionId']
    if (!meta.parentSessionId && typeof sid === 'string' && sid) meta.parentSessionId = sid
  }
  // Links a spawned agent to the tool_use that launched it. Raw entries only: compaction drops `toolUseResult`.
  const tur = (entry as Record<string, unknown>)['toolUseResult']
  if (tur && typeof tur === 'object') {
    const agentId = (tur as Record<string, unknown>)['agentId']
    if (typeof agentId === 'string' && agentId && !(agentId in meta.agentSpawnLinks)) {
      const msg = entry.message
      const content = msg && typeof msg === 'object' ? (msg as { content?: unknown }).content : undefined
      if (Array.isArray(content)) {
        const results = content.filter(
          (b): b is Record<string, unknown> =>
            !!b &&
            typeof b === 'object' &&
            (b as { type?: unknown }).type === 'tool_result' &&
            typeof (b as { tool_use_id?: unknown }).tool_use_id === 'string' &&
            !!(b as { tool_use_id?: unknown }).tool_use_id,
        )
        let spawnId: string | undefined
        if (results.length === 1) {
          spawnId = results[0]!['tool_use_id'] as string
        } else if (results.length > 1) {
          // Batched results share one entry, so the agent is paired by equal content. An ambiguous match stays
          // unlinked: the timestamp fallback is safer than a wrong id.
          const turContent = JSON.stringify((tur as Record<string, unknown>)['content'])
          const matches = results.filter(b => JSON.stringify(b['content']) === turContent)
          if (matches.length === 1) spawnId = matches[0]!['tool_use_id'] as string
        }
        if (spawnId) meta.agentSpawnLinks[agentId] = spawnId
        // Known spawn, unknown tool_use: not the same as no spawn.
        else if (!meta.ambiguousSpawnAgentIds.includes(agentId)) meta.ambiguousSpawnAgentIds.push(agentId)
      }
    }
  }
}

export function parseApiCall(
  entry: JournalEntry,
  toolResultMeta: Map<string, ToolResultMeta> | undefined,
  pricing: ScanPricing,
): ParsedApiCall | null {
  if (entry.type !== 'assistant') return null
  const msg = entry.message as AssistantMessageContent | undefined
  if (!msg?.usage || !msg?.model) return null

  const usage = msg.usage
  const cacheCreation = extractClaudeCacheCreation(usage)
  const tokens: TokenUsage = {
    inputTokens: usage.input_tokens ?? 0,
    outputTokens: usage.output_tokens ?? 0,
    cacheCreationInputTokens: cacheCreation.totalTokens,
    cacheReadInputTokens: usage.cache_read_input_tokens ?? 0,
    cachedInputTokens: 0,
    reasoningTokens: 0,
    webSearchRequests: usage.server_tool_use?.web_search_requests ?? 0,
  }

  // `content` may be a string, which would crash the helpers below and abort the scan.
  const contentBlocks = normalizeContentBlocks(msg.content)
  const tools = extractToolNames(contentBlocks)
  const skills = extractSkillNames(contentBlocks)
  const subagentTypes = extractSubagentTypes(contentBlocks)
  const costUSD = pricing.calculateCost(
    msg.model,
    tokens.inputTokens,
    tokens.outputTokens,
    tokens.cacheCreationInputTokens,
    tokens.cacheReadInputTokens,
    tokens.webSearchRequests,
    usage.speed ?? 'standard',
    cacheCreation.oneHourTokens,
  )

  const bashCmds = extractBashCommandsFromContent(contentBlocks)

  const spawnIds = contentBlocks
    .filter((b): b is ToolUseBlock => b.type === 'tool_use' && (b.name === 'Agent' || b.name === 'Task') && !!b.id)
    .map(b => b.id)

  const toolSeq: ToolCall[][] = contentBlocks
    .filter((b): b is ToolUseBlock => b.type === 'tool_use')
    .map(b => {
      const call: ToolCall = { tool: b.name }
      const inp = (b.input ?? {}) as Record<string, unknown>
      if (typeof inp['file_path'] === 'string') call.file = inp['file_path'] as string
      if (typeof inp['command'] === 'string') call.command = inp['command'] as string
      return [call]
    })

  let locAdded = 0
  let locRemoved = 0
  let toolErrors = 0
  let interrupted = false
  let userModified = false
  if (toolResultMeta && toolResultMeta.size > 0) {
    for (const b of contentBlocks) {
      if (b.type !== 'tool_use') continue
      const m = toolResultMeta.get((b as ToolUseBlock).id)
      if (!m) continue
      locAdded += m.locAdded
      locRemoved += m.locRemoved
      if (m.isError) toolErrors++
      if (m.interrupted) interrupted = true
      if (m.userModified) userModified = true
    }
  }

  return applyLocalModelSavings(
    {
      provider: 'claude',
      model: msg.model,
      usage: tokens,
      costUSD,
      tools,
      mcpTools: extractMcpTools(tools),
      skills,
      subagentTypes,
      hasAgentSpawn: tools.includes('Agent'),
      hasPlanMode: tools.includes('EnterPlanMode'),
      speed: usage.speed ?? 'standard',
      timestamp: entry.timestamp ?? '',
      bashCommands: bashCmds,
      deduplicationKey: msg.id ?? `claude:${entry.timestamp}`,
      cacheCreationOneHourTokens: cacheCreation.oneHourTokens || undefined,
      toolSequence: toolSeq.length > 0 ? toolSeq : undefined,
      ...(spawnIds.length > 0 ? { spawnToolUseIds: spawnIds } : {}),
      ...(locAdded ? { locAdded } : {}),
      ...(locRemoved ? { locRemoved } : {}),
      ...(interrupted ? { interrupted: true } : {}),
      ...(userModified ? { userModified: true } : {}),
      ...(toolErrors ? { toolErrors } : {}),
    },
    pricing,
  )
}

// Advisor tokens sit in `usage.iterations` under their own model and are not in the top-level usage, so they become
// separate calls.
export function parseAdvisorCalls(entry: JournalEntry, pricing: ScanPricing): ParsedApiCall[] {
  if (entry.type !== 'assistant') return []
  const msg = entry.message as AssistantMessageContent | undefined
  const iterations = msg?.usage?.iterations
  if (!msg?.usage || !Array.isArray(iterations)) return []

  const calls: ParsedApiCall[] = []
  const baseKey = msg.id ?? `claude:${entry.timestamp}`
  // Counts advisor entries only: compaction drops the others, and the dedup key must be the same before and after
  // it.
  let advisorOrdinal = 0
  for (const it of iterations) {
    if (!it || it.type !== 'advisor_message') continue
    const model = typeof it.model === 'string' && it.model ? it.model : msg.model
    if (!model) continue
    const index = advisorOrdinal++

    const cacheCreation = extractClaudeCacheCreation(it)
    const tokens: TokenUsage = {
      inputTokens: it.input_tokens ?? 0,
      outputTokens: it.output_tokens ?? 0,
      cacheCreationInputTokens: cacheCreation.totalTokens,
      cacheReadInputTokens: it.cache_read_input_tokens ?? 0,
      cachedInputTokens: 0,
      reasoningTokens: 0,
      webSearchRequests: it.server_tool_use?.web_search_requests ?? 0,
    }
    const speed = it.speed ?? msg.usage.speed ?? 'standard'
    const costUSD = pricing.calculateCost(
      model,
      tokens.inputTokens,
      tokens.outputTokens,
      tokens.cacheCreationInputTokens,
      tokens.cacheReadInputTokens,
      tokens.webSearchRequests,
      speed,
      cacheCreation.oneHourTokens,
    )

    calls.push(
      applyLocalModelSavings(
        {
          provider: 'claude',
          model,
          usage: tokens,
          costUSD,
          tools: [],
          mcpTools: [],
          skills: [],
          subagentTypes: [],
          hasAgentSpawn: false,
          hasPlanMode: false,
          speed,
          timestamp: entry.timestamp ?? '',
          bashCommands: [],
          deduplicationKey: `${baseKey}:advisor:${index}`,
          cacheCreationOneHourTokens: cacheCreation.oneHourTokens || undefined,
        },
        pricing,
      ),
    )
  }
  return calls
}

export function dedupeStreamingMessageIds(entries: JournalEntry[]): JournalEntry[] {
  const firstIdxById = new Map<string, number>()
  const lastIdxById = new Map<string, number>()
  for (let i = 0; i < entries.length; i++) {
    const id = getMessageId(entries[i]!)
    if (!id) continue
    if (!firstIdxById.has(id)) firstIdxById.set(id, i)
    lastIdxById.set(id, i)
  }
  if (lastIdxById.size === 0) return entries
  const result: JournalEntry[] = []
  for (let i = 0; i < entries.length; i++) {
    const id = getMessageId(entries[i]!)
    if (id && lastIdxById.get(id) !== i) continue
    if (id && firstIdxById.get(id) !== i) {
      const firstTs = entries[firstIdxById.get(id)!]!.timestamp
      result.push({ ...entries[i]!, timestamp: firstTs ?? entries[i]!.timestamp })
      continue
    }
    result.push(entries[i]!)
  }
  return result
}

export function groupIntoTurns(
  entries: JournalEntry[],
  seenMsgIds: Set<string>,
  toolResultMeta: Map<string, ToolResultMeta> | undefined,
  pricing: ScanPricing,
): ParsedTurn[] {
  const turns: ParsedTurn[] = []
  let currentUserMessage = ''
  let currentCalls: ParsedApiCall[] = []
  let currentTimestamp = ''
  let currentSessionId = ''
  // A turn without leading user text takes the branch of its first call.
  let currentBranch: string | undefined
  // A `pr-link` entry follows the assistant message that created the PR, so it belongs to the same turn.
  let currentPrRefs: string[] = []
  let currentSpawnIds: string[] = []

  for (const entry of entries) {
    const entryBranch = typeof entry.gitBranch === 'string' && entry.gitBranch ? entry.gitBranch : undefined
    if (entry.type === 'user') {
      const text = getUserMessageText(entry)
      if (text.trim()) {
        if (currentCalls.length > 0) {
          turns.push({
            userMessage: currentUserMessage,
            assistantCalls: currentCalls,
            timestamp: currentTimestamp,
            sessionId: currentSessionId,
            ...(currentBranch ? { gitBranch: currentBranch } : {}),
            ...(currentPrRefs.length > 0 ? { prRefs: [...currentPrRefs].sort() } : {}),
            ...(currentSpawnIds.length > 0 ? { spawnToolUseIds: currentSpawnIds } : {}),
          })
        }
        currentUserMessage = text
        currentCalls = []
        currentTimestamp = entry.timestamp ?? ''
        currentSessionId = entry.sessionId ?? ''
        currentBranch = entryBranch
        currentPrRefs = unionStashedPrUrls(entry, extractPrUrlsFromText(text))
        currentSpawnIds = []
      } else {
        // A user entry with only tool results starts no turn but can carry PR evidence for the current one.
        unionStashedPrUrls(entry, currentPrRefs)
      }
    } else if (entry.type === 'assistant') {
      if (entryBranch && !currentBranch) currentBranch = entryBranch
      unionStashedPrUrls(entry, currentPrRefs)
      const msgId = getMessageId(entry)
      if (msgId && seenMsgIds.has(msgId)) continue
      if (msgId) seenMsgIds.add(msgId)
      const call = parseApiCall(entry, toolResultMeta, pricing)
      if (call) {
        currentCalls.push(call)
        if (call.spawnToolUseIds)
          for (const id of call.spawnToolUseIds) if (!currentSpawnIds.includes(id)) currentSpawnIds.push(id)
      }
      for (const advisorCall of parseAdvisorCalls(entry, pricing)) currentCalls.push(advisorCall)
    } else if (entry.type === 'pr-link') {
      for (const url of prLinkEntryUrls(entry)) {
        if (!currentPrRefs.includes(url)) currentPrRefs.push(url)
      }
    }
  }

  if (currentCalls.length > 0) {
    turns.push({
      userMessage: currentUserMessage,
      assistantCalls: currentCalls,
      timestamp: currentTimestamp,
      sessionId: currentSessionId,
      ...(currentBranch ? { gitBranch: currentBranch } : {}),
      ...(currentPrRefs.length > 0 ? { prRefs: [...currentPrRefs].sort() } : {}),
      ...(currentSpawnIds.length > 0 ? { spawnToolUseIds: currentSpawnIds } : {}),
    })
  }

  return turns
}

// Needs the full turn list, in order: a spawn uses its own turn's PRs, else the last ones referenced.
/** The inventory can change when the user reloads the MCP config, so all occurrences are united. */
// Names without a tool segment (`mcp__server`, `mcp__server__`) would break consumers that split on `__`.
function isMcpToolName(name: string): boolean {
  if (!name.startsWith('mcp__')) return false
  const rest = name.slice(5)
  const sep = rest.indexOf('__')
  if (sep <= 0) return false // missing or empty server
  if (sep >= rest.length - 2) return false // missing or empty tool
  return true
}

export function extractMcpInventory(entries: JournalEntry[]): string[] {
  const inventory = new Set<string>()
  for (const entry of entries) {
    const att = entry['attachment']
    if (!att || typeof att !== 'object') continue
    const a = att as { type?: unknown; addedNames?: unknown }
    if (a.type !== 'deferred_tools_delta') continue
    if (!Array.isArray(a.addedNames)) continue
    for (const name of a.addedNames) {
      if (typeof name !== 'string') continue
      if (!isMcpToolName(name)) continue
      inventory.add(name)
    }
  }
  if (inventory.size === 0) return []
  return Array.from(inventory).sort()
}

function extractCanonicalCwd(entries: JournalEntry[]): string | undefined {
  for (const entry of entries) {
    if (typeof entry.cwd !== 'string') continue
    const cwd = entry.cwd.trim()
    if (cwd) return cwd
  }
  return undefined
}

export function buildSessionSummary(
  sessionId: string,
  project: string,
  turns: ClassifiedTurn[],
  mcpInventory?: string[],
  source?: SessionSourceMetadata,
): SessionSummary {
  const modelBreakdown: SessionSummary['modelBreakdown'] = Object.create(null)
  const toolBreakdown: SessionSummary['toolBreakdown'] = Object.create(null)
  const mcpBreakdown: SessionSummary['mcpBreakdown'] = Object.create(null)
  const bashBreakdown: SessionSummary['bashBreakdown'] = Object.create(null)
  const categoryBreakdown: SessionSummary['categoryBreakdown'] = Object.create(null)
  const skillBreakdown: SessionSummary['skillBreakdown'] = Object.create(null)
  const subagentBreakdown: SessionSummary['subagentBreakdown'] = Object.create(null)

  let totalCost = 0
  let totalSavings = 0
  let totalEstimated = 0
  let totalInput = 0
  let totalOutput = 0
  let totalReasoning = 0
  let totalCacheRead = 0
  let totalCacheWrite = 0
  let apiCalls = 0
  let firstTs = ''
  let lastTs = ''

  for (const turn of turns) {
    const turnCost = turn.assistantCalls.reduce((s, c) => s + c.costUSD, 0)
    const turnSavings = turn.assistantCalls.reduce((s, c) => s + (c.savingsUSD ?? 0), 0)

    if (!categoryBreakdown[turn.category]) {
      categoryBreakdown[turn.category] = {
        turns: 0,
        costUSD: 0,
        savingsUSD: 0,
        retries: 0,
        editTurns: 0,
        oneShotTurns: 0,
      }
    }
    categoryBreakdown[turn.category].turns++
    categoryBreakdown[turn.category].costUSD += turnCost
    categoryBreakdown[turn.category].savingsUSD += turnSavings
    if (turn.hasEdits) {
      categoryBreakdown[turn.category].editTurns++
      categoryBreakdown[turn.category].retries += turn.retries
      if (turn.retries === 0) categoryBreakdown[turn.category].oneShotTurns++
    }

    if (turn.subCategory) {
      const skillKey = turn.subCategory
      if (!skillBreakdown[skillKey]) {
        skillBreakdown[skillKey] = { turns: 0, costUSD: 0, savingsUSD: 0, editTurns: 0, oneShotTurns: 0 }
      }
      skillBreakdown[skillKey].turns++
      skillBreakdown[skillKey].costUSD += turnCost
      skillBreakdown[skillKey].savingsUSD += turnSavings
      if (turn.hasEdits) {
        skillBreakdown[skillKey].editTurns++
        if (turn.retries === 0) skillBreakdown[skillKey].oneShotTurns++
      }
    }

    for (const call of turn.assistantCalls) {
      const callSavings = call.savingsUSD ?? 0
      const callEstimated = call.isEstimated ? call.costUSD : 0
      totalCost += call.costUSD
      totalSavings += callSavings
      totalEstimated += callEstimated
      totalInput += call.usage.inputTokens
      totalOutput += call.usage.outputTokens
      totalReasoning += call.usage.reasoningTokens
      totalCacheRead += call.usage.cacheReadInputTokens
      totalCacheWrite += call.usage.cacheCreationInputTokens
      apiCalls++

      const modelKey = call.provider === 'devin' ? call.model : getShortModelName(call.model)
      if (!modelBreakdown[modelKey]) {
        modelBreakdown[modelKey] = {
          calls: 0,
          costUSD: 0,
          savingsUSD: 0,
          estimatedCostUSD: 0,
          tokens: {
            inputTokens: 0,
            outputTokens: 0,
            cacheCreationInputTokens: 0,
            cacheReadInputTokens: 0,
            cachedInputTokens: 0,
            reasoningTokens: 0,
            webSearchRequests: 0,
          },
        }
      }
      modelBreakdown[modelKey].calls++
      modelBreakdown[modelKey].costUSD += call.costUSD
      modelBreakdown[modelKey].savingsUSD += callSavings
      modelBreakdown[modelKey].estimatedCostUSD = (modelBreakdown[modelKey].estimatedCostUSD ?? 0) + callEstimated
      modelBreakdown[modelKey].tokens.inputTokens += call.usage.inputTokens
      modelBreakdown[modelKey].tokens.outputTokens += call.usage.outputTokens
      modelBreakdown[modelKey].tokens.cacheReadInputTokens += call.usage.cacheReadInputTokens
      modelBreakdown[modelKey].tokens.cacheCreationInputTokens += call.usage.cacheCreationInputTokens
      modelBreakdown[modelKey].tokens.reasoningTokens += call.usage.reasoningTokens

      for (const tool of extractCoreTools(call.tools)) {
        toolBreakdown[tool] = toolBreakdown[tool] ?? { calls: 0 }
        toolBreakdown[tool].calls++
      }
      for (const mcp of call.mcpTools) {
        const server = mcp.split('__')[1] ?? mcp
        mcpBreakdown[server] = mcpBreakdown[server] ?? { calls: 0 }
        mcpBreakdown[server].calls++
      }
      for (const cmd of call.bashCommands) {
        bashBreakdown[cmd] = bashBreakdown[cmd] ?? { calls: 0 }
        bashBreakdown[cmd].calls++
      }
      for (const sat of call.subagentTypes) {
        subagentBreakdown[sat] = subagentBreakdown[sat] ?? { calls: 0, costUSD: 0, savingsUSD: 0 }
        subagentBreakdown[sat].calls++
        subagentBreakdown[sat].costUSD += call.costUSD
        subagentBreakdown[sat].savingsUSD += callSavings
      }

      if (!firstTs || call.timestamp < firstTs) firstTs = call.timestamp
      if (!lastTs || call.timestamp > lastTs) lastTs = call.timestamp
    }
  }

  return {
    sessionId,
    project,
    firstTimestamp: firstTs || turns[0]?.timestamp || '',
    lastTimestamp: lastTs || turns[turns.length - 1]?.timestamp || '',
    totalCostUSD: totalCost,
    totalSavingsUSD: totalSavings,
    totalEstimatedCostUSD: totalEstimated,
    totalInputTokens: totalInput,
    totalOutputTokens: totalOutput,
    totalReasoningTokens: totalReasoning,
    totalCacheReadTokens: totalCacheRead,
    totalCacheWriteTokens: totalCacheWrite,
    apiCalls,
    turns,
    modelBreakdown,
    toolBreakdown,
    mcpBreakdown,
    bashBreakdown,
    categoryBreakdown,
    skillBreakdown,
    subagentBreakdown,
    ...(source ? { source } : {}),
    ...(mcpInventory && mcpInventory.length > 0 ? { mcpInventory } : {}),
  }
}

// Recursive because workflow runs nest transcripts in `subagents/workflows/<wf>/`.
const collectJsonlIntoEffect = Effect.fnUntraced(function* (
  dir: string,
  out: Set<string>,
): Effect.fn.Return<void, Error> {
  const entries = yield* parserFileIo(() => readdir(dir, { withFileTypes: true })).pipe(
    Effect.catch(() => Effect.succeed([])),
  )
  for (const e of entries) {
    const p = join(dir, e.name)
    if (e.isDirectory()) yield* collectJsonlIntoEffect(p, out)
    else if (e.name.endsWith('.jsonl')) out.add(p)
  }
})

const collectJsonlFilesEffect = Effect.fnUntraced(function* (dirPath: string): Effect.fn.Return<string[], Error> {
  const files = yield* parserFileIo(() => readdir(dirPath)).pipe(Effect.catch(() => Effect.succeed([])))
  const jsonlFiles = new Set(files.filter(f => f.endsWith('.jsonl')).map(f => join(dirPath, f)))

  yield* collectJsonlIntoEffect(join(dirPath, 'subagents'), jsonlFiles)
  for (const entry of files) {
    if (entry.endsWith('.jsonl')) continue
    yield* collectJsonlIntoEffect(join(dirPath, entry, 'subagents'), jsonlFiles)
  }

  return [...jsonlFiles]
})

// Subagent transcripts have a sibling `.meta.json` with the `agentType`; ordinary sessions have none.
const claudeAgentMetadataSchema = Schema.fromJsonString(Schema.Struct({ agentType: Schema.optional(Schema.String) }))
const decodeClaudeAgentMetadata = Schema.decodeUnknownEffect(claudeAgentMetadataSchema)

export const readAgentTypeEffect = Effect.fnUntraced(function* (
  filePath: string,
): Effect.fn.Return<string | undefined, Error> {
  if (!/[\\/]subagents[\\/]/.test(filePath)) return undefined
  const metaPath = filePath.replace(/\.jsonl$/, '.meta.json')
  const readResult = yield* Effect.result(parserFileIo(() => readFile(metaPath, { encoding: 'utf8' })))
  if (readResult._tag === 'Success') {
    const decoded = yield* Effect.result(decodeClaudeAgentMetadata(readResult.success))
    if (decoded._tag === 'Success' && decoded.success.agentType?.trim()) {
      return decoded.success.agentType.trim().slice(0, 100)
    }
  }
  return /[\\/]subagents[\\/]workflows[\\/]/.test(filePath) ? 'workflow-subagent' : undefined
})

const scanProjectDirsEffect = Effect.fnUntraced(function* (
  dirs: Array<{ path: string; name: string; source?: SessionSourceMetadata }>,
  seenMsgIds: Set<string>,
  diskCache: SessionCache,
  dateRange: DateRange | undefined,
  // Lets the caller save partial progress, so a killed scan resumes instead of starting over.
  onFileParsed: (() => Effect.Effect<void, Error, AppConfig | FileSystem.FileSystem>) | undefined,
  readOnly: boolean,
  onDelta: DeltaHandler | undefined,
  pricing: ScanPricing,
): Effect.fn.Return<ProjectSummary[], Error, AppConfig | FileSystem.FileSystem> {
  const { paths } = yield* AppConfig
  const section = getOrCreateProviderSection(diskCache, 'claude', paths)
  const allDiscoveredFiles = new Set<string>()

  type FileInfo = {
    dirName: string
    fp: FileFingerprint
    source?: SessionSourceMetadata
  }
  const unchangedFiles: Array<{
    filePath: string
    dirName: string
    source?: SessionSourceMetadata
    cached: CachedFile
  }> = []
  const changedFiles: Array<{
    filePath: string
    info: FileInfo
    verdict: 'new' | 'appended' | 'modified'
    append?: { cached: CachedFile; readFromOffset: number }
  }> = []

  // Failed files are emitted too, so the scan can count them; the ledger consumer must skip them.
  const emitDelta = Effect.fnUntraced(function* (
    filePath: string,
    verdict: ScanDeltaVerdict,
    cachedFile: CachedFile,
  ): Effect.fn.Return<void, Error> {
    if (readOnly || !onDelta) return
    yield* safeEmitDeltaEffect(onDelta, {
      provider: 'claude',
      envFingerprint: section.envFingerprint,
      filePath,
      verdict,
      cachedFile,
    })
  })

  const discoverProgress = createScanProgress('scanning claude project dirs', dirs.length)
  let dirsDone = 0
  for (const { path: dirPath, name: dirName, source } of dirs) {
    const jsonlFiles = yield* collectJsonlFilesEffect(dirPath)
    for (const filePath of jsonlFiles) {
      allDiscoveredFiles.add(filePath)
      const fp = yield* Effect.uninterruptible(fingerprintFileEffect(filePath))
      if (!fp) continue

      const cached = section.files[filePath]
      const action = reconcileFile(fp, cached)
      // Caches from before the current PR detection need one full re-parse, never the append shortcut. The `modified`
      // verdict makes the ledger replace rows instead of duplicating them.
      const forceEvidenceReparse = !readOnly && sectionNeedsPrEvidenceReparse(section) && !cached?.failed
      if (cached && !forceEvidenceReparse && (readOnly || action.action === 'unchanged')) {
        unchangedFiles.push({ filePath, dirName, source, cached: section.files[filePath]! })
      } else if (!readOnly) {
        if (action.action === 'appended' && !forceEvidenceReparse) {
          changedFiles.push({
            filePath,
            info: { dirName, fp, source },
            verdict: 'appended',
            append: { cached: section.files[filePath]!, readFromOffset: action.readFromOffset },
          })
          continue
        }
        changedFiles.push({
          filePath,
          info: { dirName, fp, source },
          verdict: action.action === 'new' ? 'new' : 'modified',
        })
      }
    }
    dirsDone++
    yield* discoverProgress.tick(dirsDone)
  }
  yield* discoverProgress.finish()

  // Cached sessions whose source file is gone. Read-only mode shows them all; write mode keeps only those with PR
  // links, whose spend cannot be parsed again.
  const yieldPoint = makeYieldPoint()
  for (const [filePath, cached] of Object.entries(section.files)) {
    yield* yieldPoint
    if (allDiscoveredFiles.has(filePath)) continue
    if (!readOnly && !cached.prLinks?.length) continue
    const dirName = cached.canonicalProjectName ?? cached.turns[0]?.calls[0]?.project ?? basename(dirname(filePath))
    unchangedFiles.push({ filePath, dirName, cached })
  }

  const yieldPointSeed = makeYieldPoint()
  for (const { cached } of unchangedFiles) {
    yield* yieldPointSeed
    for (const turn of cached.turns) {
      for (const call of turn.calls) {
        seenMsgIds.add(call.deduplicationKey)
      }
    }
  }

  // The ledger ignores unchanged deltas, but the scan counts them.
  for (const { filePath, cached } of unchangedFiles) {
    yield* emitDelta(filePath, 'unchanged', cached)
  }

  const parseProgress = createScanProgress('parsing changed claude sessions', changedFiles.length)
  const progressTotal = changedFiles.length
  let filesDone = 0
  emitScanProgress({ kind: 'tick', provider: 'claude', done: 0, total: progressTotal }, paths)
  for (const { filePath, info, append, verdict } of changedFiles) {
    const priorEntry = section.files[filePath]
    delete section.files[filePath]
    const parseFile = Effect.gen(function* () {
      if (append) {
        // Parses only the appended bytes. The result must be identical to a full re-parse (see mergeBoundaryCalls).
        const tracker = { lastCompleteLineOffset: append.readFromOffset }
        const toolResultMeta = new Map<string, ToolResultMeta>()
        const sessionMeta = emptySessionMeta()
        const newEntries = yield* parseClaudeEntriesEffect(filePath, tracker, append.readFromOffset, {
          toolResultMeta,
          sessionMeta,
        })
        const cached = append.cached

        // A streamed message id from the cached part can be repeated in the appended part. Counting both or keeping
        // the older one is wrong, so any overlap forces a full re-parse.
        const cachedIds = new Set(cached.turns.flatMap(t => t.calls.map(c => c.deduplicationKey)))
        const straddles =
          newEntries !== null &&
          newEntries.some(e => {
            const id = getMessageId(e)
            return id !== null && cachedIds.has(id)
          })
        if (!straddles) {
          const newTurns = newEntries
            ? parsedTurnsToCachedTurns(
                groupIntoTurns(dedupeStreamingMessageIds(newEntries), seenMsgIds, toolResultMeta, pricing),
              )
            : []

          const mergedTurns: CachedTurn[] = cached.turns.map(t => ({ ...t, calls: [...t.calls] }))
          if (newTurns.length > 0) {
            let startIdx = 0
            // Without a leading user message, the first new turn continues the last cached one.
            if (!newTurns[0]!.userMessage.trim() && mergedTurns.length > 0) {
              const last = mergedTurns[mergedTurns.length - 1]!
              last.calls = mergeBoundaryCalls(last.calls, newTurns[0]!.calls)
              const refs = Array.from(new Set([...(last.prRefs ?? []), ...(newTurns[0]!.prRefs ?? [])])).sort()
              if (refs.length > 0) last.prRefs = refs
              const spawnIds = Array.from(
                new Set([...(last.spawnToolUseIds ?? []), ...(newTurns[0]!.spawnToolUseIds ?? [])]),
              )
              if (spawnIds.length > 0) last.spawnToolUseIds = spawnIds
              startIdx = 1
            }
            for (let i = startIdx; i < newTurns.length; i++) mergedTurns.push(newTurns[i]!)
          }

          // Only unchanged files seeded these keys, and later files deduplicate against them.
          for (const t of cached.turns) for (const c of t.calls) seenMsgIds.add(c.deduplicationKey)

          // The first cwd wins, so derive it again only when the cached part had none.
          let canonicalCwd = cached.canonicalCwd
          let canonicalProjectName = cached.canonicalProjectName
          let workingDirectory = cached.workingDirectory
          if (canonicalCwd === undefined && newEntries) {
            const cwd = extractCanonicalCwd(newEntries)
            workingDirectory = workingDirectory ?? cwd
            const canonical =
              cwd && !isCoworkSession(cwd, filePath, paths) ? yield* resolveCanonicalProjectPathEffect(cwd) : undefined
            canonicalCwd = canonical?.path
            canonicalProjectName = canonical?.isWorktree ? projectNameFromPath(canonical.path, info.dirName) : undefined
          }

          const mcpInventory = newEntries
            ? Array.from(new Set([...cached.mcpInventory, ...extractMcpInventory(newEntries)])).sort()
            : cached.mcpInventory

          // The title is last-wins; the parent id and spawn links keep their first value.
          const mergedTitle = sessionMeta.title ?? cached.title
          const mergedPrLinks = Array.from(new Set([...(cached.prLinks ?? []), ...sessionMeta.prLinks]))
          const mergedSidechain = cached.isSidechain === true || sessionMeta.isSidechain
          const mergedParentSessionId = cached.parentSessionId ?? sessionMeta.parentSessionId
          const mergedSpawnLinks = { ...sessionMeta.agentSpawnLinks, ...cached.agentSpawnLinks }
          const mergedAmbiguousIds = Array.from(
            new Set([...(cached.ambiguousSpawnAgentIds ?? []), ...sessionMeta.ambiguousSpawnAgentIds]),
          )

          section.files[filePath] = {
            fingerprint: info.fp,
            lastCompleteLineOffset: tracker.lastCompleteLineOffset,
            canonicalCwd,
            ...(workingDirectory ? { workingDirectory } : {}),
            canonicalProjectName,
            mcpInventory,
            turns: mergedTurns,
            agentType: cached.agentType,
            ...(mergedTitle ? { title: mergedTitle } : {}),
            ...(mergedPrLinks.length > 0 ? { prLinks: mergedPrLinks } : {}),
            ...(mergedSidechain ? { isSidechain: true } : {}),
            ...(mergedParentSessionId ? { parentSessionId: mergedParentSessionId } : {}),
            ...(Object.keys(mergedSpawnLinks).length > 0 ? { agentSpawnLinks: mergedSpawnLinks } : {}),
            ...(mergedAmbiguousIds.length > 0 ? { ambiguousSpawnAgentIds: mergedAmbiguousIds } : {}),
          }
          ;(diskCache as { _dirty?: boolean })._dirty = true
          return 'appended' as const
        }
        // Straddled: fall through to the full re-parse below.
      }

      const tracker = { lastCompleteLineOffset: 0 }
      const toolResultMeta = new Map<string, ToolResultMeta>()
      const sessionMeta = emptySessionMeta()
      const entries = yield* parseClaudeEntriesEffect(filePath, tracker, undefined, { toolResultMeta, sessionMeta })
      if (!entries) return undefined

      const turns = groupIntoTurns(dedupeStreamingMessageIds(entries), seenMsgIds, toolResultMeta, pricing)
      const cwd = extractCanonicalCwd(entries)
      const canonical =
        cwd && !isCoworkSession(cwd, filePath, paths) ? yield* resolveCanonicalProjectPathEffect(cwd) : undefined
      const agentType = yield* readAgentTypeEffect(filePath)
      section.files[filePath] = {
        fingerprint: info.fp,
        lastCompleteLineOffset: tracker.lastCompleteLineOffset,
        canonicalCwd: canonical?.path,
        ...(cwd ? { workingDirectory: cwd } : {}),
        canonicalProjectName: canonical?.isWorktree ? projectNameFromPath(canonical.path, info.dirName) : undefined,
        mcpInventory: extractMcpInventory(entries),
        turns: parsedTurnsToCachedTurns(turns),
        agentType,
        ...(sessionMeta.title ? { title: sessionMeta.title } : {}),
        ...(sessionMeta.prLinks.length > 0 ? { prLinks: sessionMeta.prLinks } : {}),
        ...(sessionMeta.isSidechain ? { isSidechain: true } : {}),
        ...(sessionMeta.parentSessionId ? { parentSessionId: sessionMeta.parentSessionId } : {}),
        ...(Object.keys(sessionMeta.agentSpawnLinks).length > 0
          ? { agentSpawnLinks: sessionMeta.agentSpawnLinks }
          : {}),
        ...(sessionMeta.ambiguousSpawnAgentIds.length > 0
          ? { ambiguousSpawnAgentIds: sessionMeta.ambiguousSpawnAgentIds }
          : {}),
      }
      ;(diskCache as { _dirty?: boolean })._dirty = true

      return verdict
    }).pipe(
      catchUnlessScanAborted(error => {
        section.files[filePath] = { fingerprint: info.fp, mcpInventory: [], turns: [], failed: true }
        ;(diskCache as { _dirty?: boolean })._dirty = true
        warnProviderParseFailure('claude', filePath, error)
        return Effect.succeed(verdict)
      }),
    )
    yield* Effect.gen(function* () {
      const settledVerdict = yield* parseFile
      filesDone++
      yield* parseProgress.tick(filesDone)
      if (settledVerdict === undefined) return
      if (filesDone % 50 === 0 || filesDone === progressTotal) {
        emitScanProgress({ kind: 'tick', provider: 'claude', done: filesDone, total: progressTotal }, paths)
      }
      yield* emitDelta(filePath, settledVerdict, section.files[filePath]!)
      if (onFileParsed) yield* onFileParsed()
    }).pipe(
      Effect.onExit(exit =>
        Effect.sync(() => {
          if (exit._tag !== 'Failure') return
          if (priorEntry) section.files[filePath] = priorEntry
          else delete section.files[filePath]
        }),
      ),
    )
  }
  yield* parseProgress.finish()

  if (!readOnly && dirs.length > 0) {
    for (const cachedPath of Object.keys(section.files)) {
      if (allDiscoveredFiles.has(cachedPath)) continue
      // Keep orphans with PR links: their spend cannot be parsed again.
      if (section.files[cachedPath]?.prLinks?.length) continue
      delete section.files[cachedPath]
      ;(diskCache as { _dirty?: boolean })._dirty = true
    }
  }

  // With `onDelta` the caller discards the summaries, and building them would load the whole history on every scan.
  if (!readOnly && sectionNeedsPrEvidenceReparse(section)) {
    section.prEvidenceV2 = true
    ;(diskCache as { _dirty?: boolean })._dirty = true
  }
  if (!onDelta) {
    return buildClaudeProjectSummaries(unchangedFiles, changedFiles, section, dateRange, pricing)
  }
  return []
})

function buildClaudeProjectSummaries(
  unchangedFiles: Array<{ filePath: string; dirName: string; source?: SessionSourceMetadata; cached: CachedFile }>,
  changedFiles: Array<{
    filePath: string
    info: { dirName: string; source?: SessionSourceMetadata }
    verdict: 'new' | 'appended' | 'modified'
  }>,
  section: ProviderSection,
  dateRange: DateRange | undefined,
  pricing: ScanPricing,
): ProjectSummary[] {
  const projectMap = new Map<
    string,
    {
      project: string
      projectPath: string
      sessions: SessionSummary[]
      anchors: SessionSummary[]
      dirNames: Set<string>
    }
  >()

  const allFiles = [
    ...unchangedFiles.map(f => ({ filePath: f.filePath, dirName: f.dirName, source: f.source })),
    ...changedFiles.map(f => ({ filePath: f.filePath, dirName: f.info.dirName, source: f.info.source })),
  ]

  for (const { filePath, dirName, source } of allFiles) {
    const cachedFile = section.files[filePath]
    if (!cachedFile || cachedFile.turns.length === 0) continue

    // Must run before the date filter: a branch is stored only on the turn where it changes, and that turn may be
    // filtered out.
    let carriedBranch: string | undefined
    // The PRs active when the range starts, taken from the turns before it.
    let carriedPrRefs: string[] | undefined
    let prRefsAtRangeStart: string[] | undefined
    let frozePrRefs = !dateRange
    let classifiedTurns = cachedFile.turns.map(turn => {
      if (turn.gitBranch) carriedBranch = turn.gitBranch
      if (dateRange && !frozePrRefs) {
        const firstTs = turn.calls[0]?.timestamp
        if (firstTs && new Date(firstTs) >= dateRange.start) {
          prRefsAtRangeStart = carriedPrRefs
          frozePrRefs = true
        }
      }
      if (turn.prRefs?.length) carriedPrRefs = turn.prRefs
      return cachedTurnToClassified(turn, carriedBranch, pricing)
    })
    // From the full turn list: the turn that showed the branch may be outside the range.
    const everHadBranch = carriedBranch !== undefined

    // From the full turn list, so a subagent finds its PR even when the turn that launched it is outside the range.
    const spawnPrSets = cachedFile.prLinks?.length ? buildSpawnPrSets(cachedFile.turns) : {}

    if (dateRange) {
      classifiedTurns = classifiedTurns.filter(turn => {
        if (turn.assistantCalls.length === 0) return false
        const firstCallTs = turn.assistantCalls[0]!.timestamp
        if (!firstCallTs) return false
        const ts = new Date(firstCallTs)
        return ts >= dateRange.start && ts <= dateRange.end
      })
    }

    // A parent whose turns are all out of range is kept as a zero-cost anchor, because an in-range subagent still
    // needs its PR links. Anchors stay out of `sessions` so they never affect counts or averages.
    const isSpawnAnchor = Object.keys(spawnPrSets).length > 0 && cachedFile.isSidechain !== true
    const anchorOnly = classifiedTurns.length === 0 && isSpawnAnchor
    if (classifiedTurns.length === 0 && !isSpawnAnchor) continue

    const sessionId = basename(filePath, '.jsonl')
    const projectPath = cachedFile.canonicalCwd ?? claudeSlugFallbackPath(dirName)
    const projectName = cachedFile.canonicalProjectName ?? dirName
    const mcpInv = cachedFile.mcpInventory.length > 0 ? cachedFile.mcpInventory : undefined
    const session = buildSessionSummary(sessionId, projectName, classifiedTurns, mcpInv, source)
    if (cachedFile.workingDirectory) session.workingDirectory = cachedFile.workingDirectory
    session.agentType = cachedFile.agentType
    if (everHadBranch) session.everHadBranch = true
    const observedPrLinks = new Set(classifiedTurns.flatMap(turn => turn.prRefs ?? []))
    for (const link of cachedFile.prLinks ?? []) observedPrLinks.add(link)
    if (observedPrLinks.size) {
      session.prLinks = [...observedPrLinks].sort()
      session.prAttributionSource = cachedFile.prLinks?.length ? 'transcript' : 'explicit-reference'
    }
    if (prRefsAtRangeStart?.length) session.prRefsAtRangeStart = prRefsAtRangeStart
    if (cachedFile.title) session.title = cachedFile.title
    // The transcript's `sessionId` is authoritative even when it disagrees with the folder, as on a resumed
    // session.
    if (cachedFile.isSidechain) {
      if (cachedFile.parentSessionId) session.parentSessionId = cachedFile.parentSessionId
      session.agentId = sessionId.startsWith('agent-') ? sessionId.slice('agent-'.length) : sessionId
    }
    if (cachedFile.agentSpawnLinks && Object.keys(cachedFile.agentSpawnLinks).length > 0) {
      session.agentSpawnLinks = cachedFile.agentSpawnLinks
    }
    if (cachedFile.ambiguousSpawnAgentIds?.length) session.ambiguousSpawnAgentIds = cachedFile.ambiguousSpawnAgentIds
    if (Object.keys(spawnPrSets).length > 0) session.spawnPrSets = spawnPrSets

    if (session.apiCalls > 0 || anchorOnly) {
      const projectKey = cachedFile.canonicalCwd ? normalizeProjectPathKey(cachedFile.canonicalCwd) : `slug:${dirName}`
      const existing = projectMap.get(projectKey)
      const target = existing ?? {
        project: projectName,
        projectPath,
        sessions: [],
        anchors: [],
        dirNames: new Set([dirName]),
      }
      if (anchorOnly) target.anchors.push(session)
      else target.sessions.push(session)
      target.dirNames.add(dirName)
      if (!existing) projectMap.set(projectKey, target)
    }
  }

  const cwdKeyByDirName = new Map<string, string>()
  for (const [key, entry] of projectMap) {
    if (key.startsWith('slug:')) continue
    for (const dirName of entry.dirNames) {
      if (!cwdKeyByDirName.has(dirName)) cwdKeyByDirName.set(dirName, key)
    }
  }
  for (const [key, entry] of [...projectMap]) {
    if (!key.startsWith('slug:')) continue
    const cwdKey = cwdKeyByDirName.get(entry.project)
    if (!cwdKey) continue
    const target = projectMap.get(cwdKey)!
    target.sessions.push(...entry.sessions)
    target.anchors.push(...entry.anchors)
    projectMap.delete(key)
  }

  const projects: ProjectSummary[] = []
  for (const { project, projectPath, sessions, anchors } of projectMap.values()) {
    projects.push(summarizeProject(project, projectPath, sessions, anchors))
  }

  return projects
}

// The only place proxy matching happens. A proxied project keeps its full API-rate cost and records it as
// `totalProxiedCostUSD`.
function summarizeProject(
  project: string,
  projectPath: string,
  sessions: SessionSummary[],
  anchors: SessionSummary[] = [],
): ProjectSummary {
  const totalCostUSD = sessions.reduce((s, sess) => s + sess.totalCostUSD, 0)
  return {
    project,
    projectPath,
    sessions,
    totalCostUSD,
    totalSavingsUSD: sessions.reduce((s, sess) => s + sess.totalSavingsUSD, 0),
    totalEstimatedCostUSD: sessions.reduce((s, sess) => s + (sess.totalEstimatedCostUSD ?? 0), 0),
    totalApiCalls: sessions.reduce((s, sess) => s + sess.apiCalls, 0),
    totalProxiedCostUSD: isProxiedPath(projectPath) ? totalCostUSD : 0,
    ...(anchors.length > 0 ? { subagentAnchors: anchors } : {}),
  }
}

// Full PR URLs only: a bare "#123" does not name a repository and could move spend to the wrong one.
function providerCallToTurn(call: ParsedProviderCall, pricing: ScanPricing): ParsedTurn {
  const tools = call.tools
  const usage: TokenUsage = {
    inputTokens: call.inputTokens,
    outputTokens: call.outputTokens,
    cacheCreationInputTokens: call.cacheCreationInputTokens,
    cacheReadInputTokens: call.cacheReadInputTokens,
    cachedInputTokens: call.cachedInputTokens,
    reasoningTokens: call.reasoningTokens,
    webSearchRequests: call.webSearchRequests,
  }

  const apiCall: ParsedApiCall = applyLocalModelSavings(
    {
      provider: call.provider,
      model: call.model,
      usage,
      costUSD: call.costUSD,
      tools,
      mcpTools: extractMcpTools(tools),
      skills: call.skills ?? [],
      subagentTypes: call.subagentTypes ?? [],
      hasAgentSpawn: tools.includes('Agent'),
      hasPlanMode: tools.includes('EnterPlanMode'),
      speed: call.speed,
      timestamp: call.timestamp,
      bashCommands: call.bashCommands,
      deduplicationKey: call.deduplicationKey,
      isEstimated: call.costIsEstimated,
    },
    pricing,
  )

  const prRefs = extractPrUrlsFromProviderCall(call)
  return {
    userMessage: call.userMessage,
    assistantCalls: [apiCall],
    timestamp: call.timestamp,
    sessionId: call.sessionId,
    ...(prRefs.length ? { prRefs } : {}),
  }
}

function providerCallToCachedCall(call: ParsedProviderCall): CachedCall {
  return {
    provider: call.provider,
    model: call.model,
    usage: {
      inputTokens: call.inputTokens,
      outputTokens: call.outputTokens,
      cacheCreationInputTokens: call.cacheCreationInputTokens,
      cacheReadInputTokens: call.cacheReadInputTokens,
      cachedInputTokens: call.cachedInputTokens,
      reasoningTokens: call.reasoningTokens,
      webSearchRequests: call.webSearchRequests,
      cacheCreationOneHourTokens: 0,
    },
    costUSD:
      call.provider === 'mistral-vibe' ||
      call.provider === 'antigravity' ||
      call.provider === 'devin' ||
      call.provider === 'vercel-gateway' ||
      call.provider === 'hermes' ||
      call.provider === 'kiro' ||
      call.provider === 'codewhale' ||
      call.provider === 'quickdesk'
        ? call.costUSD
        : undefined,
    isEstimated: call.costIsEstimated || undefined,
    speed: call.speed,
    timestamp: call.timestamp,
    tools: call.tools,
    bashCommands: call.bashCommands,
    skills: call.skills ?? [],
    subagentTypes: call.subagentTypes ?? [],
    deduplicationKey: call.deduplicationKey,
    project: call.project,
    projectPath: call.projectPath,
    workingDirectory: call.workingDirectory,
    toolSequence: call.toolSequence,
    ...(call.locAdded ? { locAdded: call.locAdded } : {}),
    ...(call.locRemoved ? { locRemoved: call.locRemoved } : {}),
    ...(call.editFailed ? { editFailed: call.editFailed } : {}),
  }
}

const canonicalizeProviderCallProjectEffect = Effect.fnUntraced(function* (
  call: ParsedProviderCall,
): Effect.fn.Return<ParsedProviderCall, Error> {
  if (!call.projectPath) return call

  const canonical = yield* resolveCanonicalProjectPathEffect(call.projectPath)
  if (!canonical.isWorktree) return { ...call, workingDirectory: call.workingDirectory ?? call.projectPath }

  return {
    ...call,
    workingDirectory: call.workingDirectory ?? call.projectPath,
    project: projectNameFromPath(canonical.path, call.project ?? canonical.path),
    projectPath: canonical.path,
  }
})

function apiCallToCachedCall(call: ParsedApiCall): CachedCall {
  return {
    provider: call.provider,
    model: call.model,
    usage: { ...call.usage, cacheCreationOneHourTokens: call.cacheCreationOneHourTokens ?? 0 },
    isEstimated: call.isEstimated || undefined,
    speed: call.speed,
    timestamp: call.timestamp,
    tools: call.tools,
    bashCommands: call.bashCommands,
    skills: call.skills,
    subagentTypes: call.subagentTypes,
    deduplicationKey: call.deduplicationKey,
    toolSequence: call.toolSequence,
    ...(call.locAdded ? { locAdded: call.locAdded } : {}),
    ...(call.locRemoved ? { locRemoved: call.locRemoved } : {}),
    ...(call.interrupted ? { interrupted: true } : {}),
    ...(call.userModified ? { userModified: true } : {}),
    ...(call.toolErrors ? { toolErrors: call.toolErrors } : {}),
  }
}

function parsedTurnToCachedTurn(turn: ParsedTurn): CachedTurn {
  return {
    timestamp: turn.timestamp,
    sessionId: turn.sessionId,
    userMessage: turn.userMessage.slice(0, 2000),
    calls: turn.assistantCalls.map(apiCallToCachedCall),
    ...(turn.prRefs?.length ? { prRefs: turn.prRefs } : {}),
    ...(turn.spawnToolUseIds?.length ? { spawnToolUseIds: turn.spawnToolUseIds } : {}),
  }
}

// The branch is stored only when it changes within the batch; readers carry the last value forward.
export function parsedTurnsToCachedTurns(turns: ParsedTurn[]): CachedTurn[] {
  const out: CachedTurn[] = []
  let prevBranch: string | undefined
  for (const turn of turns) {
    const cached = parsedTurnToCachedTurn(turn)
    if (turn.gitBranch && turn.gitBranch !== prevBranch) cached.gitBranch = turn.gitBranch
    if (turn.gitBranch) prevBranch = turn.gitBranch
    out.push(cached)
  }
  return out
}

function providerCallToCachedTurn(call: ParsedProviderCall): CachedTurn {
  const prRefs = extractPrUrlsFromProviderCall(call)
  return {
    timestamp: call.timestamp,
    sessionId: call.sessionId,
    userMessage: call.userMessage.slice(0, 2000),
    calls: [providerCallToCachedCall(call)],
    ...(prRefs.length ? { prRefs } : {}),
  }
}

function providerCallsToCachedTurns(calls: ParsedProviderCall[]): CachedTurn[] {
  const turns: CachedTurn[] = []
  const grouped = new Map<string, CachedTurn>()

  for (const call of calls) {
    if (!call.turnId) {
      turns.push(providerCallToCachedTurn(call))
      continue
    }

    const key = `${call.sessionId}\0${call.turnId}`
    let turn = grouped.get(key)
    if (!turn) {
      const prRefs = extractPrUrlsFromProviderCall(call)
      turn = {
        timestamp: call.timestamp,
        sessionId: call.sessionId,
        userMessage: call.userMessage.slice(0, 2000),
        calls: [],
        ...(prRefs.length ? { prRefs } : {}),
      }
      grouped.set(key, turn)
      turns.push(turn)
    }
    turn.calls.push(providerCallToCachedCall(call))
    const refs = extractPrUrlsFromProviderCall(call)
    if (refs.length) turn.prRefs = [...new Set([...(turn.prRefs ?? []), ...refs])].sort()
  }

  return turns
}

function cachedCallToApiCall(call: CachedCall, pricing: ScanPricing): ParsedApiCall {
  const u = call.usage
  const outputForCost = billableOutputTokens(call.provider, u.outputTokens, u.reasoningTokens)
  const costUSD = pricing.calculateCost(
    call.model,
    u.inputTokens,
    outputForCost,
    u.cacheCreationInputTokens,
    u.cacheReadInputTokens,
    u.webSearchRequests,
    call.speed,
    u.cacheCreationOneHourTokens,
  )
  return applyLocalModelSavings(
    {
      provider: call.provider,
      model: call.model,
      usage: {
        inputTokens: u.inputTokens,
        outputTokens: u.outputTokens,
        cacheCreationInputTokens: u.cacheCreationInputTokens,
        cacheReadInputTokens: u.cacheReadInputTokens,
        cachedInputTokens: u.cachedInputTokens,
        reasoningTokens: u.reasoningTokens,
        webSearchRequests: u.webSearchRequests,
      },
      costUSD: call.costUSD ?? costUSD,
      isEstimated: call.isEstimated,
      tools: call.tools,
      mcpTools: extractMcpTools(call.tools),
      skills: call.skills,
      subagentTypes: call.subagentTypes ?? [],
      hasAgentSpawn: call.tools.includes('Agent'),
      hasPlanMode: call.tools.includes('EnterPlanMode'),
      speed: call.speed,
      timestamp: call.timestamp,
      bashCommands: call.bashCommands,
      deduplicationKey: call.deduplicationKey,
      cacheCreationOneHourTokens: u.cacheCreationOneHourTokens || undefined,
      toolSequence: call.toolSequence,
    },
    pricing,
  )
}

// `resolvedBranch` is the last branch stored at or before this turn, because the cache omits unchanged ones.
export function cachedTurnToClassified(
  turn: CachedTurn,
  resolvedBranch: string | undefined,
  pricing: ScanPricing,
): ClassifiedTurn {
  const branch = turn.gitBranch ?? resolvedBranch
  // Turns cached before PR capture: extract again from the saved text.
  const prRefs = turn.prRefs?.length
    ? turn.prRefs
    : extractPrUrlsFromProviderCall({
        userMessage: turn.userMessage,
        bashCommands: turn.calls.flatMap(c => c.bashCommands ?? []),
        toolSequence: turn.calls.flatMap(c => c.toolSequence ?? []),
      })
  const parsed: ParsedTurn = {
    userMessage: turn.userMessage,
    assistantCalls: turn.calls.map(call => cachedCallToApiCall(call, pricing)),
    timestamp: turn.timestamp,
    sessionId: turn.sessionId,
    ...(branch ? { gitBranch: branch } : {}),
    ...(prRefs.length ? { prRefs } : {}),
    ...(turn.spawnToolUseIds?.length ? { spawnToolUseIds: turn.spawnToolUseIds } : {}),
  }
  return classifyTurn(parsed)
}

// Must match what a full re-parse produces: a repeated message keeps its last occurrence and its first timestamp.
// Synthetic `claude:<ts>` keys are never merged.
function mergeBoundaryCalls(cachedCalls: CachedCall[], newCalls: CachedCall[]): CachedCall[] {
  const combined = [...cachedCalls, ...newCalls]
  const firstIdx = new Map<string, number>()
  const lastIdx = new Map<string, number>()
  for (let i = 0; i < combined.length; i++) {
    const key = combined[i]!.deduplicationKey
    if (key.startsWith('claude:')) continue
    if (!firstIdx.has(key)) firstIdx.set(key, i)
    lastIdx.set(key, i)
  }
  if (lastIdx.size === 0) return combined
  const result: CachedCall[] = []
  for (let i = 0; i < combined.length; i++) {
    const call = combined[i]!
    const key = call.deduplicationKey
    if (key.startsWith('claude:')) {
      result.push(call)
      continue
    }
    if (lastIdx.get(key) !== i) continue
    if (firstIdx.get(key) !== i) {
      result.push({ ...call, timestamp: combined[firstIdx.get(key)!]!.timestamp })
      continue
    }
    result.push(call)
  }
  return result
}

/** The stream owns the ReadStream and waits for its close event on interruption. */
export const parseClaudeEntriesEffect = Effect.fnUntraced(function* (
  filePath: string,
  tracker: { lastCompleteLineOffset: number },
  startByteOffset?: number,
  collectors?: { toolResultMeta?: Map<string, ToolResultMeta>; sessionMeta?: SessionMeta },
): Effect.fn.Return<JournalEntry[] | null, Error> {
  const entries: JournalEntry[] = []
  yield* Stream.runForEach(
    readSessionLinesStream(filePath, undefined, {
      largeLineAsBuffer: true,
      byteOffsetTracker: tracker,
      ...(startByteOffset !== undefined ? { startByteOffset } : {}),
    }),
    line =>
      Effect.sync(() => {
        const entry = parseJsonlLine(line)
        if (!entry) return
        if (collectors?.toolResultMeta) collectToolResultMeta(entry, collectors.toolResultMeta)
        if (collectors?.sessionMeta) collectSessionMeta(entry, collectors.sessionMeta)
        entries.push(compactEntry(entry))
      }),
  )
  return entries.length === 0 ? null : entries
})

function getOrCreateProviderSection(cache: SessionCache, provider: string, paths: AppPaths): ProviderSection {
  const envFp = computeEnvFingerprint(provider, paths)
  const existing = cache.providers[provider]
  if (existing && existing.envFingerprint === envFp) return existing
  const section: ProviderSection = { envFingerprint: envFp, files: {} }
  // For durable providers the cache is the only record of pruned rows, so entries whose source is gone survive a
  // fingerprint change.
  if (existing && DURABLE_PROVIDER_NAMES.has(provider)) {
    for (const [path, file] of Object.entries(existing.files)) {
      if (!existsSync(path)) section.files[path] = file
    }
  }
  cache.providers[provider] = section
  return section
}

function cachedFileNeedsProviderReparse(
  providerName: string,
  sourcePath: string,
  cached: CachedFile,
  cacheDir: string,
): boolean {
  // Antigravity data comes from a live server: an empty entry may only mean it was down.
  if (providerName === 'antigravity') return shouldReparseAntigravitySource(sourcePath, cached.turns.length, cacheDir)

  // Devin usage is enriched from sessions.db, which the transcript's fingerprint does not cover.
  if (providerName === 'devin') return true

  if (providerName !== 'gemini') return false

  return cached.turns.some(turn => turn.calls.some(call => call.deduplicationKey === `gemini:${turn.sessionId}`))
}

const warnedProviderReadFailures = new Set<string>()

function warnProviderReadFailureOnce(providerName: string, err: unknown): void {
  const key = `${providerName}:sqlite-busy`
  if (warnedProviderReadFailures.has(key)) return
  warnedProviderReadFailures.add(key)
  if (isSqliteBusyError(err)) {
    queueLogRecord({
      logEvent: 'scan.file-error',
      level: 'warn',
      fields: { op: 'scan', provider: providerName, code: 'busy' },
    })
  }
}

// Capped per provider and run, so a systemic failure shows without flooding the log.
const parseFailureCounts = new Map<string, number>()
const PARSE_FAILURE_WARN_CAP = 5

function warnProviderParseFailure(providerName: string, sourcePath: string, err: unknown): void {
  const n = (parseFailureCounts.get(providerName) ?? 0) + 1
  parseFailureCounts.set(providerName, n)
  if (n > PARSE_FAILURE_WARN_CAP) return
  // Code only: messages embed paths and payloads.
  const code = (err as NodeJS.ErrnoException | undefined)?.code ?? 'parse-failed'
  queueLogRecord({
    logEvent: 'scan.file-error',
    level: 'warn',
    fields: { op: 'scan', provider: providerName, file: logFileName(sourcePath), code },
  })
}

// For example macOS data that needs Full Disk Access: one locked provider must not abort the whole scan.
function isPermissionError(err: unknown): boolean {
  const code = (err as NodeJS.ErrnoException | undefined)?.code
  return code === 'EPERM' || code === 'EACCES'
}

// Yields to the event loop so that a long cold scan keeps the process responsive.
const YIELD_EVERY = 25

const yieldToEventLoopEffect = Effect.callback<undefined>(resume => {
  const pending = setImmediate(() => resume(Effect.succeed(undefined)))
  return Effect.sync(() => clearImmediate(pending))
})

// Set before an interactive UI renders: the `\r` progress line on stderr would garble the same terminal.
let interactiveScanUI = false
export function setInteractiveScanUI(active = true): void {
  interactiveScanUI = active
}

// The prefix lets the reader pick events out of a stderr that also carries warnings.
export const PROGRESS_LINE_PREFIX = 'WATCHTOWER_PROGRESS '
export type ScanProgressEvent =
  // True only for a full hydration. A warm scan emits the same events, so gate any indexing UI on this flag.
  | { kind: 'providers'; providers: string[]; cold?: boolean }
  | { kind: 'provider'; provider: string; state: 'start' | 'done' | 'skipped'; files?: number }
  | { kind: 'tick'; provider: string; done: number; total: number }

export function emitScanProgress(event: ScanProgressEvent, paths: AppPaths): void {
  if (overrideFor(paths, 'WATCHTOWER_PROGRESS') !== '1') return
  try {
    process.stderr.write(`${PROGRESS_LINE_PREFIX}${JSON.stringify(event)}\n`)
  } catch {
    /* stderr closed */
  }
}

// Balances the work lost on interruption against the cost of rewriting the full cache.
const PROGRESS_SAVE_THROTTLE_MS = 5000

export function createScanProgress(
  label: string,
  total: number,
): {
  tick(done: number): Effect.Effect<void>
  finish(): Effect.Effect<void>
} {
  const show = !interactiveScanUI && total > 20 && process.stderr.isTTY === true
  let lastWrite: number | null = null
  return {
    tick: Effect.fnUntraced(function* (done: number) {
      if (done % YIELD_EVERY === 0) yield* yieldToEventLoopEffect
      if (!show) return
      const now = yield* Clock.currentTimeMillis
      if (done !== total && lastWrite !== null && now - lastWrite < 100) return
      lastWrite = now
      process.stderr.write(`\rwatchtower: ${label} ${done}/${total}…`)
    }),
    finish(): Effect.Effect<void> {
      return Effect.sync(() => {
        if (show) process.stderr.write('\r\x1b[K')
      })
    },
  }
}

const parseProviderSourcesEffect = Effect.fnUntraced(function* (
  providerName: string,
  sources: SessionSource[],
  seenKeys: Set<string>,
  diskCache: SessionCache,
  dateRange?: DateRange,
  readOnly = false,
  onDelta?: DeltaHandler,
  onUnparsed?: (provider: string, count: number) => void,
  context: ProviderScanContext = {},
): Effect.fn.Return<ProjectSummary[], Error, AppConfig | FileSystem.FileSystem> {
  const { paths } = yield* AppConfig
  const pricing = context.pricing ?? captureScanPricing(paths)
  const discoveredProvider = yield* getProviderEffect(providerName)
  if (!discoveredProvider || !isSessionProvider(discoveredProvider)) return []
  const provider = discoveredProvider

  const section = getOrCreateProviderSection(diskCache, providerName, paths)
  const allDiscoveredFiles = new Set<string>()
  const servedSources = [...sources]

  type SourceInfo = {
    source: SessionSource
    fp: FileFingerprint
    verdict: 'new' | 'modified'
  }
  const unchangedSources: Array<{ source: SessionSource; cached: CachedFile }> = []
  const changedSources: SourceInfo[] = []

  // Failed files are emitted for counting; the ledger consumer must skip them. The durable flag stops the store
  // from deleting rows already ported.
  const emitProviderDelta = Effect.fnUntraced(function* (
    path: string,
    verdict: ScanDeltaVerdict,
    cachedFile: CachedFile,
    source?: SessionSource,
  ): Effect.fn.Return<void, Error> {
    if (readOnly || !onDelta) return
    yield* safeEmitDeltaEffect(onDelta, {
      provider: providerName,
      envFingerprint: section.envFingerprint,
      filePath: path,
      verdict,
      cachedFile,
      ...(provider.durableSources ? { durable: true } : {}),
      ...(source?.project ? { project: source.project } : {}),
      ...(source?.workingDirectory ? { workingDirectory: source.workingDirectory } : {}),
    })
  })

  for (const source of sources) {
    allDiscoveredFiles.add(source.path)

    // No file to fingerprint: fetched every run, with mtime = now so the date filter never excludes it.
    if (provider.network && !readOnly) {
      const nowMs = yield* Clock.currentTimeMillis
      changedSources.push({ source, fp: { dev: 0, ino: 0, mtimeMs: nowMs, sizeBytes: 0 }, verdict: 'modified' })
      continue
    }

    const fp = yield* fingerprintFileEffect(source.path)
    if (!fp) continue

    const cached = section.files[source.path]
    const action = reconcileFile(fp, cached)
    // One full re-parse for caches from before the current PR detection, as in the Claude path above.
    const forceEvidenceReparse = !readOnly && sectionNeedsPrEvidenceReparse(section) && !cached?.failed
    // An unchanged file that already failed is not read again.
    if (
      cached &&
      !forceEvidenceReparse &&
      (readOnly ||
        (action.action === 'unchanged' &&
          (cached.failed || !cachedFileNeedsProviderReparse(providerName, source.path, cached, paths.cacheDir))))
    ) {
      unchangedSources.push({ source, cached })
    } else if (!readOnly) {
      changedSources.push({ source, fp, verdict: action.action === 'new' ? 'new' : 'modified' })
    }
  }

  if (readOnly) {
    const yieldPoint = makeYieldPoint()
    for (const [path, cached] of Object.entries(section.files)) {
      yield* yieldPoint
      if (allDiscoveredFiles.has(path)) continue
      servedSources.push({
        provider: providerName,
        path,
        project: cached.turns[0]?.calls[0]?.project ?? providerName,
      })
      allDiscoveredFiles.add(path)
      unchangedSources.push({ source: servedSources[servedSources.length - 1]!, cached })
    }
  }

  // Separate from `seenKeys`, so parsing does not suppress query-time output.
  const parserDedup = new Set(seenKeys)
  const yieldPointSeed = makeYieldPoint()
  for (const { cached } of unchangedSources) {
    yield* yieldPointSeed
    for (const turn of cached.turns) {
      for (const call of turn.calls) {
        parserDedup.add(call.deduplicationKey)
      }
    }
  }

  for (const { source, cached } of unchangedSources) {
    yield* emitProviderDelta(source.path, 'unchanged', cached, source)
  }

  let didParse = false
  // Several sources can share one path (conversations in one database), so a path is cleared only once.
  const clearedPaths = new Set<string>()
  let activeParse: { readonly path: string; readonly priorEntry: CachedFile | undefined } | undefined
  yield* Effect.onExit(
    Effect.onExit(
      Effect.gen(function* () {
        for (const { source, fp, verdict } of changedSources) {
          const priorEntry = section.files[source.path]
          activeParse = { path: source.path, priorEntry }
          if (dateRange) {
            if (fp.mtimeMs < dateRange.start.getTime()) continue
          }

          // Durable entries are never cleared: they may hold data already pruned at the source.
          if (!provider.durableSources && !clearedPaths.has(source.path)) {
            delete section.files[source.path]
            clearedPaths.add(source.path)
          }

          const parser = provider.createSessionParser(
            source,
            parserDedup,
            dateRange,
            context.pricing ? context : { ...context, pricing },
          )

          try {
            // A call that fails the shared schema is counted and skipped, so a provider's format change never fails
            // the scan (ADR 0003).
            const providerCalls: ParsedProviderCall[] = []
            const tally: UnparsedTally = { count: 0 }
            const collectCall = (call: ParsedProviderCall): void => {
              const parsed = parseOrSkip(
                parsedProviderCallSchema,
                call,
                tally,
                `${providerName} session ${source.path}`,
              )
              if (parsed) providerCalls.push(parsed)
            }
            const streamResult = yield* Effect.result(
              Stream.runForEach(
                parser.parseStream(
                  Effect.sync(() => {
                    tally.count++
                  }),
                ),
                call =>
                  Effect.gen(function* () {
                    yield* Effect.sync(() => collectCall(call))
                  }),
              ),
            )
            if (streamResult._tag === 'Failure') throw streamResult.failure
            if (tally.count > 0) onUnparsed?.(providerName, tally.count)
            const canonicalization = yield* Effect.result(
              Effect.forEach(providerCalls, call => canonicalizeProviderCallProjectEffect(call), {
                concurrency: 'unbounded',
              }),
            )
            if (canonicalization._tag === 'Failure') throw canonicalization.failure
            const canonicalCalls = canonicalization.success
            const turns = providerCallsToCachedTurns(canonicalCalls)

            // Durable providers only append turns with new dedup keys; existing turns are never deleted.
            if (provider.durableSources) {
              const existingEntry = section.files[source.path]
              if (existingEntry) {
                const existingKeys = new Set(existingEntry.turns.flatMap(t => t.calls.map(c => c.deduplicationKey)))
                const newTurns = turns.filter(t => t.calls.every(c => !existingKeys.has(c.deduplicationKey)))
                section.files[source.path] = {
                  ...existingEntry,
                  turns: [...existingEntry.turns, ...newTurns],
                  fingerprint: fp,
                }
              } else {
                section.files[source.path] = { fingerprint: fp, mcpInventory: [], turns }
              }
            } else {
              // The stale entry was cleared above, so an existing one comes from another source on the same path.
              const existingCacheEntry = section.files[source.path]
              if (existingCacheEntry) {
                section.files[source.path] = {
                  ...existingCacheEntry,
                  turns: [...existingCacheEntry.turns, ...turns],
                }
              } else {
                section.files[source.path] = { fingerprint: fp, mcpInventory: [], turns }
              }
            }
            didParse = true
            ;(diskCache as { _dirty?: boolean })._dirty = true
            const deltaResult = yield* Effect.result(
              emitProviderDelta(source.path, verdict, section.files[source.path]!, source),
            )
            if (deltaResult._tag === 'Failure') throw deltaResult.failure
            activeParse = undefined
          } catch (err) {
            if (isScanAbortedError(err)) {
              if (priorEntry) section.files[source.path] = priorEntry
              else delete section.files[source.path]
              return yield* Effect.fail(err as Error)
            }
            if (isSqliteBusyError(err)) {
              warnProviderReadFailureOnce(providerName, err)
              activeParse = undefined
              continue
            }
            // One malformed file must not abort the run. The marker avoids reading it again until it changes.
            section.files[source.path] = { fingerprint: fp, mcpInventory: [], turns: [], failed: true }
            ;(diskCache as { _dirty?: boolean })._dirty = true
            warnProviderParseFailure(providerName, source.path, err)
            activeParse = undefined
            continue
          }
        }
      }),
      exit =>
        Effect.sync(() => {
          if (exit._tag !== 'Failure' || !activeParse) return
          if (activeParse.priorEntry) section.files[activeParse.path] = activeParse.priorEntry
          else delete section.files[activeParse.path]
          activeParse = undefined
        }),
    ),
    exit =>
      Effect.gen(function* () {
        if ((exit._tag === 'Failure' && Cause.hasInterrupts(exit.cause)) || !didParse) return
        if (providerName === 'codex') yield* Effect.scoped(flushCodexCacheEffect())
        if (providerName === 'antigravity') {
          const liveIds = new Set(sources.map(s => antigravityCascadeIdFromPath(s.path)))
          yield* flushAntigravityCacheEffect(liveIds)
        }
      }),
  )

  if (!readOnly && provider.durableSources && !section.durable) {
    section.durable = true
    ;(diskCache as { _dirty?: boolean })._dirty = true
  }

  if (!readOnly && sources.length > 0 && !provider.durableSources) {
    for (const cachedPath of Object.keys(section.files)) {
      if (!allDiscoveredFiles.has(cachedPath)) {
        delete section.files[cachedPath]
        ;(diskCache as { _dirty?: boolean })._dirty = true
      }
    }
  }

  // Entries with no call in the last 90 days are dropped, so the durable cache stays bounded.
  if (!readOnly && provider.durableSources) {
    const nowMs = yield* Clock.currentTimeMillis
    const cutoffMs = nowMs - 90 * 24 * 60 * 60 * 1000
    for (const [cachedPath, cachedFile] of Object.entries(section.files)) {
      const newestTs = cachedFile.turns
        .flatMap(t => t.calls)
        .map(c => new Date(c.timestamp).getTime())
        .filter(ts => !isNaN(ts))
        .reduce((max, ts) => Math.max(max, ts), 0)
      if (newestTs > 0 && newestTs < cutoffMs) {
        delete section.files[cachedPath]
        ;(diskCache as { _dirty?: boolean })._dirty = true
      }
    }
  }

  // Sources pruned at the origin still count. The ledger ignores rows it already has, so repeating this is safe.
  if (!readOnly && provider.durableSources && onDelta) {
    for (const [path, cachedFile] of Object.entries(section.files)) {
      if (allDiscoveredFiles.has(path)) continue
      yield* emitProviderDelta(path, 'appended', cachedFile)
    }
  }

  if (!readOnly && sectionNeedsPrEvidenceReparse(section)) {
    section.prEvidenceV2 = true
    ;(diskCache as { _dirty?: boolean })._dirty = true
  }

  // With `onDelta` the summaries are discarded, so they are not built. `seenKeys` must still be filled, or the next
  // provider would port the same call twice.
  if (onDelta) {
    for (const source of servedSources) {
      const cachedFile = section.files[source.path]
      if (!cachedFile) continue
      for (const turn of cachedFile.turns) {
        const hasDup = turn.calls.some(c => seenKeys.has(c.deduplicationKey))
        if (hasDup) continue
        for (const c of turn.calls) seenKeys.add(c.deduplicationKey)
      }
    }
    if (provider.durableSources) {
      for (const [cachedPath, cachedFile] of Object.entries(section.files)) {
        if (allDiscoveredFiles.has(cachedPath)) continue
        for (const turn of cachedFile.turns) {
          const hasDup = turn.calls.some(c => seenKeys.has(c.deduplicationKey))
          if (hasDup) continue
          for (const c of turn.calls) seenKeys.add(c.deduplicationKey)
        }
      }
    }
    return []
  }

  // `seenKeys` is shared across providers so that a call seen by two of them counts once.
  const sessionMap = new Map<
    string,
    {
      project: string
      projectPath?: string
      workingDirectory?: string
      turns: ClassifiedTurn[]
      prLinks?: Set<string>
      title?: string
    }
  >()

  for (const source of servedSources) {
    const cachedFile = section.files[source.path]
    if (!cachedFile) continue

    for (const turn of cachedFile.turns) {
      const hasDup = turn.calls.some(c => seenKeys.has(c.deduplicationKey))
      if (hasDup) continue

      for (const c of turn.calls) seenKeys.add(c.deduplicationKey)

      if (dateRange) {
        const callTs = turn.calls[0]?.timestamp
        if (!callTs) continue
        const ts = new Date(callTs)
        if (ts < dateRange.start || ts > dateRange.end) continue
      }

      const classified = cachedTurnToClassified(turn, undefined, pricing)
      const project = turn.calls[0]?.project ?? source.project
      const key = `${providerName}:${turn.sessionId}:${project}`

      const existing = sessionMap.get(key)
      if (existing) {
        existing.turns.push(classified)
        if (!existing.projectPath && turn.calls[0]?.projectPath) {
          existing.projectPath = turn.calls[0]!.projectPath
        }
        if (!existing.workingDirectory && turn.calls[0]?.workingDirectory)
          existing.workingDirectory = turn.calls[0].workingDirectory
        if (cachedFile.prLinks?.length) {
          const links = (existing.prLinks ??= new Set())
          for (const link of cachedFile.prLinks) links.add(link)
        }
        if (!existing.title && cachedFile.title) existing.title = cachedFile.title
      } else {
        sessionMap.set(key, {
          project,
          projectPath: turn.calls[0]?.projectPath,
          workingDirectory: turn.calls[0]?.workingDirectory,
          turns: [classified],
          ...(cachedFile.prLinks?.length ? { prLinks: new Set(cachedFile.prLinks) } : {}),
          ...(cachedFile.title ? { title: cachedFile.title } : {}),
        })
      }
    }
  }

  // Durable entries no longer discovered still count, so past totals never drop.
  if (provider.durableSources) {
    for (const [cachedPath, cachedFile] of Object.entries(section.files)) {
      if (allDiscoveredFiles.has(cachedPath)) continue // already counted above

      for (const turn of cachedFile.turns) {
        const hasDup = turn.calls.some(c => seenKeys.has(c.deduplicationKey))
        if (hasDup) continue

        for (const c of turn.calls) seenKeys.add(c.deduplicationKey)

        if (dateRange) {
          const callTs = turn.calls[0]?.timestamp
          if (!callTs) continue
          const ts = new Date(callTs)
          if (ts < dateRange.start || ts > dateRange.end) continue
        }

        const classified = cachedTurnToClassified(turn, undefined, pricing)
        const project = turn.calls[0]?.project ?? providerName
        const key = `${providerName}:${turn.sessionId}:${project}`

        const existingEntry = sessionMap.get(key)
        if (existingEntry) {
          existingEntry.turns.push(classified)
          if (!existingEntry.projectPath && turn.calls[0]?.projectPath) {
            existingEntry.projectPath = turn.calls[0]!.projectPath
          }
        } else {
          sessionMap.set(key, {
            project,
            projectPath: turn.calls[0]?.projectPath,
            workingDirectory: turn.calls[0]?.workingDirectory,
            turns: [classified],
          })
        }
      }
    }
  }

  const projectMap = new Map<string, { projectPath?: string; sessions: SessionSummary[] }>()
  for (const [key, { project, projectPath, workingDirectory, turns, prLinks, title }] of sessionMap) {
    const sessionId = key.split(':')[1] ?? key
    const session = buildSessionSummary(sessionId, project, turns)
    const explicitLinks = new Set(turns.flatMap(turn => turn.prRefs ?? []))
    for (const link of prLinks ?? []) explicitLinks.add(link)
    if (explicitLinks.size) {
      session.prLinks = [...explicitLinks].sort()
      session.prAttributionSource = prLinks?.size ? 'transcript' : 'explicit-reference'
    }
    if (workingDirectory) session.workingDirectory = workingDirectory
    if (title) session.title = title
    if (session.apiCalls > 0) {
      const existing = projectMap.get(project)
      if (existing) {
        existing.sessions.push(session)
        if (!existing.projectPath && projectPath) existing.projectPath = projectPath
      } else {
        projectMap.set(project, { projectPath, sessions: [session] })
      }
    }
  }

  const projects: ProjectSummary[] = []
  for (const [dirName, { projectPath, sessions }] of projectMap) {
    projects.push(summarizeProject(dirName, projectPath ?? claudeSlugFallbackPath(dirName), sessions))
  }

  return projects
})

const CACHE_TTL_MS = 180_000
const MAX_CACHE_ENTRIES = 10
const sessionCache = new Map<string, { data: ProjectSummary[]; ts: number }>()

function cacheKey(dateRange: DateRange | undefined, providerFilter: string | undefined, paths: AppPaths): string {
  const s = dateRange ? `${dateRange.start.getTime()}:${dateRange.end.getTime()}` : 'none'
  // The key includes the Claude config folders, so a long-lived process does not serve data from a previous
  // configuration.
  const claudeEnv =
    (overrideFor(paths, 'CLAUDE_CONFIG_DIRS') ?? '') + '|' + (overrideFor(paths, 'CLAUDE_CONFIG_DIR') ?? '')
  // Proxy attribution is cached with the result, so its config is part of the key.
  return `${s}:${providerFilter ?? 'all'}:${claudeEnv}:${getProxyPathsConfigHash()}`
}

export function clearSessionCache(): void {
  sessionCache.clear()
}

function cachePut(key: string, data: ProjectSummary[], now: number): void {
  for (const [k, v] of sessionCache) {
    if (now - v.ts > CACHE_TTL_MS) sessionCache.delete(k)
  }
  if (sessionCache.size >= MAX_CACHE_ENTRIES) {
    const oldest = [...sessionCache.entries()].sort((a, b) => a[1].ts - b[1].ts)[0]
    if (oldest) sessionCache.delete(oldest[0])
  }
  sessionCache.set(key, { data, ts: now })
}

export function filterProjectsByName(
  projects: ProjectSummary[],
  include?: string[],
  exclude?: string[],
): ProjectSummary[] {
  let result = projects
  if (include && include.length > 0) {
    const patterns = include.map(s => s.toLowerCase())
    result = result.filter(p => {
      const name = p.project.toLowerCase()
      const path = p.projectPath.toLowerCase()
      return patterns.some(pat => name.includes(pat) || path.includes(pat))
    })
  }
  if (exclude && exclude.length > 0) {
    const patterns = exclude.map(s => s.toLowerCase())
    result = result.filter(p => {
      const name = p.project.toLowerCase()
      const path = p.projectPath.toLowerCase()
      return !patterns.some(pat => name.includes(pat) || path.includes(pat))
    })
  }
  return result
}

function turnIsInDateRange(turn: ClassifiedTurn, dateRange: DateRange): boolean {
  if (turn.assistantCalls.length === 0) return false
  const firstCallTs = turn.assistantCalls[0]!.timestamp
  if (!firstCallTs) return false
  const ts = new Date(firstCallTs)
  return ts >= dateRange.start && ts <= dateRange.end
}

function turnDayString(turn: ClassifiedTurn): string | null {
  if (turn.assistantCalls.length === 0) return null
  const ts = turn.assistantCalls[0]!.timestamp
  if (!ts) return null
  const d = new Date(ts)
  const y = d.getFullYear()
  const m = String(d.getMonth() + 1).padStart(2, '0')
  const day = String(d.getDate()).padStart(2, '0')
  return `${y}-${m}-${day}`
}

// Anchors are kept as they are: a rebuild would lose their linkage fields.
function isSpawnParent(session: SessionSummary): boolean {
  return !!session.spawnPrSets && !!session.prLinks?.length
}

// buildSessionSummary derives only turn fields. Without these, a filtered child cannot be linked and a filtered
// parent loses its PRs.
function carryLinkageFields(rebuilt: SessionSummary, original: SessionSummary): void {
  if (original.everHadBranch) rebuilt.everHadBranch = true
  if (original.prLinks?.length) rebuilt.prLinks = original.prLinks
  if (original.prAttributionSource) rebuilt.prAttributionSource = original.prAttributionSource
  if (original.workingDirectory) rebuilt.workingDirectory = original.workingDirectory
  // prRefsAtRangeStart is left out: it must be recomputed for the narrower slice.
  if (original.parentSessionId) rebuilt.parentSessionId = original.parentSessionId
  if (original.agentId) rebuilt.agentId = original.agentId
  if (original.agentSpawnLinks) rebuilt.agentSpawnLinks = original.agentSpawnLinks
  if (original.spawnPrSets) rebuilt.spawnPrSets = original.spawnPrSets
  if (original.ambiguousSpawnAgentIds?.length) rebuilt.ambiguousSpawnAgentIds = original.ambiguousSpawnAgentIds
  if (original.title) rebuilt.title = original.title
  if (original.agentType) rebuilt.agentType = original.agentType
}

// The PRs active at the slice's start. Reusing the wider range's value would miss a PR switch in between. A turn
// exactly on the boundary belongs to the slice.
function recomputeRangeStartPrRefs(original: SessionSummary, sliceStartMs: number): string[] | undefined {
  // Chosen by timestamp, not position. Ties break on the sorted refs, so input order never matters.
  let current = original.prRefsAtRangeStart
  let bestMs = -Infinity
  let bestKey = ''
  for (const turn of original.turns) {
    if (!turn.prRefs?.length) continue
    const ts = turn.assistantCalls[0]?.timestamp
    if (!ts) continue
    const tMs = new Date(ts).getTime()
    if (Number.isNaN(tMs) || tMs >= sliceStartMs) continue
    const key = [...turn.prRefs].sort().join(',')
    if (tMs > bestMs || (tMs === bestMs && key > bestKey)) {
      bestMs = tMs
      bestKey = key
      current = turn.prRefs
    }
  }
  return current
}

function applyRecomputedRangeStart(rebuilt: SessionSummary, original: SessionSummary, sliceStartMs: number): void {
  const rs = recomputeRangeStartPrRefs(original, sliceStartMs)
  if (rs?.length) rebuilt.prRefsAtRangeStart = rs
  else delete rebuilt.prRefsAtRangeStart
}

// Local midnight, in epoch milliseconds.
function earliestDayStartMs(days: Set<string>): number {
  const earliest = [...days].sort()[0]
  return earliest ? new Date(`${earliest}T00:00:00`).getTime() : NaN
}

// Selected days may not be contiguous: the first turn of each day gets the PRs carried from the full history,
// including unselected days.
function seedFilteredTurnsPerDay(original: SessionSummary, filteredTurns: ClassifiedTurn[]): ClassifiedTurn[] {
  const out: ClassifiedTurn[] = []
  let lastDay: string | null = null
  for (const turn of filteredTurns) {
    const day = turnDayString(turn)
    if (day !== null && day !== lastDay) {
      lastDay = day
      if (!turn.prRefs?.length) {
        const carried = recomputeRangeStartPrRefs(original, new Date(`${day}T00:00:00`).getTime())
        if (carried?.length) {
          out.push({ ...turn, prRefs: carried })
          continue
        }
      }
    }
    out.push(turn)
  }
  return out
}

// Compares the full identity: sessions of different providers can share a raw id and must both stay.
function dedupeAnchors(anchors: SessionSummary[], survivingIdentities: Set<string>): SessionSummary[] {
  if (survivingIdentities.size === 0) return anchors
  return anchors.filter(a => !survivingIdentities.has(sessionIdentity(a)))
}

export function filterProjectsByDays(projects: ProjectSummary[], days: Set<string>): ProjectSummary[] {
  const sliceStartMs = earliestDayStartMs(days)
  const filtered: ProjectSummary[] = []
  for (const project of projects) {
    const sessions: SessionSummary[] = []
    // A parent with no turns on the selected days becomes an anchor, so its children still resolve.
    const anchors: SessionSummary[] = [...(project.subagentAnchors ?? [])]
    const survivingIdentities = new Set<string>()
    for (const session of project.sessions) {
      const turns = session.turns.filter(turn => {
        const ds = turnDayString(turn)
        return ds !== null && days.has(ds)
      })
      if (turns.length === 0) {
        if (isSpawnParent(session)) anchors.push(session)
        continue
      }
      const seeded = seedFilteredTurnsPerDay(session, turns)
      const rebuilt = buildSessionSummary(
        session.sessionId,
        session.project,
        seeded,
        session.mcpInventory,
        session.source,
      )
      carryLinkageFields(rebuilt, session)
      if (!Number.isNaN(sliceStartMs)) applyRecomputedRangeStart(rebuilt, session, sliceStartMs)
      // The identity before filtering, which is what a duplicate anchor carries.
      survivingIdentities.add(sessionIdentity(session))
      sessions.push(rebuilt)
    }
    const dedupedAnchors = dedupeAnchors(anchors, survivingIdentities)
    if (sessions.length === 0 && dedupedAnchors.length === 0) continue
    filtered.push(summarizeProject(project.project, project.projectPath, sessions, dedupedAnchors))
  }
  return filtered.sort((a, b) => b.totalCostUSD - a.totalCostUSD)
}

// Every additive total must be summed here, or users of several providers get under-reported figures.
// `totalSavingsUSD` is not summed (known gap); `totalProxiedCostUSD` is derived again after the merge.
export function mergeProjectsByCrossProviderKey(projects: ProjectSummary[]): Map<string, ProjectSummary> {
  const crossProviderKey = (p: ProjectSummary): string => {
    const path = p.projectPath.replace(/\\/g, '/').replace(/^\/+/, '').toLowerCase()
    return path.includes('/') ? path : p.project.toLowerCase()
  }
  const mergedMap = new Map<string, ProjectSummary>()
  for (const p of projects) {
    const key = crossProviderKey(p)
    const existing = mergedMap.get(key)
    if (existing) {
      existing.sessions.push(...p.sessions)
      if (p.subagentAnchors?.length)
        existing.subagentAnchors = [...(existing.subagentAnchors ?? []), ...p.subagentAnchors]
      existing.totalCostUSD += p.totalCostUSD
      existing.totalEstimatedCostUSD = (existing.totalEstimatedCostUSD ?? 0) + (p.totalEstimatedCostUSD ?? 0)
      existing.totalApiCalls += p.totalApiCalls
    } else {
      mergedMap.set(key, { ...p })
    }
  }
  return mergedMap
}

function summaryProvider(session: SessionSummary): string {
  return session.turns.flatMap(t => t.assistantCalls)[0]?.provider ?? 'unknown'
}

function normalizedWorkingDirectory(path: string | undefined): string | null {
  if (!path?.trim()) return null
  return path.trim().replace(/\\/g, '/').replace(/\/+$/, '').toLowerCase()
}

function normalizedPrompt(text: string): string {
  return text.replace(/\s+/g, ' ').trim()
}

function assignCorrelatedPrs(
  session: SessionSummary,
  urls: readonly string[],
  source: 'working-directory' | 'launcher-prompt',
): void {
  if (session.prLinks?.length || urls.length === 0) return
  const refs = [...new Set(urls)].sort()
  session.prLinks = refs
  session.prAttributionSource = source
  // The first turn is enough: later turns carry the refs forward.
  if (session.turns[0] && !session.turns[0].prRefs?.length) session.turns[0].prRefs = refs
}

/**
 * Evidence is an exact launch prompt in a linked session's command, or an exact cwd shared with a single PR.
 * Timestamps only narrow the comparisons; conflicting evidence stays unassigned.
 */
export function correlateCrossProviderPrSessions(projects: ProjectSummary[]): void {
  const sessions = projects.flatMap(p => p.sessions)
  const linked = sessions.filter(s => s.prLinks?.length)
  // Claude sidechains already fold into their parent and must not become PR rows of their own.
  const candidates = sessions.filter(s => !s.prLinks?.length && !s.parentSessionId)
  const evidence = new Map<SessionSummary, string[]>(linked.map(s => [s, s.prLinks!]))

  // Used as evidence only, without changing the child: a review launched inside a subagent inherits the PR, while
  // the subagent still folds exactly once.
  for (const resolved of resolveSubagentAttribution(
    sessions,
    projects.flatMap(p => p.subagentAnchors ?? []),
  ).values()) {
    for (const child of resolved) {
      // With several PRs it is unclear which one a nested review was about.
      if (child.unlinked || child.prSet?.length !== 1) continue
      const matches = sessions.filter(s => !s.prLinks?.length && s.agentId === child.fold.agentId)
      if (matches.length === 1) evidence.set(matches[0]!, child.prSet)
    }
  }

  type Launch = { atMs: number; provider: string; refs: string[]; commands: string[] }
  const launches: Launch[] = []
  for (const [session, evidenceRefs] of evidence) {
    // A linked session's full PR list says nothing about which one was active at the start; only a range-start
    // value or a turn does.
    let active = session.prLinks?.length ? (session.prRefsAtRangeStart ?? []) : evidenceRefs
    for (const turn of session.turns) {
      if (turn.prRefs?.length) active = turn.prRefs
      if (active.length === 0) continue
      for (const call of turn.assistantCalls) {
        const commands = (call.toolSequence ?? [])
          .flat()
          .map(tool => (typeof tool.command === 'string' ? normalizedPrompt(tool.command) : ''))
          .filter(command => command.length > 0)
        if (commands.length === 0) continue
        const atMs = Date.parse(call.timestamp || turn.timestamp)
        if (Number.isFinite(atMs)) launches.push({ atMs, provider: call.provider, refs: active, commands })
      }
    }
  }

  const PROMPT_PREFIX = 160
  const PROMPT_MIN = 80
  const LAUNCH_WINDOW_MS = 15 * 60 * 1000
  for (const session of candidates) {
    const provider = summaryProvider(session)
    const prompt = session.turns.map(t => normalizedPrompt(t.userMessage)).find(text => text.length >= PROMPT_MIN)
    if (!prompt) continue
    const prefix = prompt.slice(0, PROMPT_PREFIX)
    const startedMs = Date.parse(session.firstTimestamp)
    if (!Number.isFinite(startedMs)) continue
    const matches = launches.filter(
      launch =>
        launch.provider !== provider &&
        Math.abs(launch.atMs - startedMs) <= LAUNCH_WINDOW_MS &&
        launch.commands.some(command => command.includes(prefix)),
    )
    const refSets = new Map(matches.map(m => [m.refs.slice().sort().join('\0'), m.refs]))
    if (refSets.size === 1) {
      assignCorrelatedPrs(session, [...refSets.values()][0]!, 'launcher-prompt')
      if (session.prLinks?.length) evidence.set(session, session.prLinks)
    }
  }

  // Only a cwd that maps to a single PR set counts: a main checkout serves many PRs.
  const refsByCwd = new Map<string, Map<string, string[]>>()
  for (const [session, evidenceRefs] of evidence) {
    const cwd = normalizedWorkingDirectory(session.workingDirectory)
    if (!cwd || evidenceRefs.length !== 1) continue
    const refs = evidenceRefs.slice().sort()
    const sets = refsByCwd.get(cwd) ?? new Map<string, string[]>()
    sets.set(refs.join('\0'), refs)
    refsByCwd.set(cwd, sets)
  }
  for (const session of sessions) {
    if (session.prLinks?.length || session.parentSessionId) continue
    const cwd = normalizedWorkingDirectory(session.workingDirectory)
    if (!cwd) continue
    const sets = refsByCwd.get(cwd)
    if (sets?.size === 1) assignCorrelatedPrs(session, [...sets.values()][0]!, 'working-directory')
  }
}

export function filterProjectsByClaudeConfigSource(projects: ProjectSummary[], sourceId: string): ProjectSummary[] {
  const filtered: ProjectSummary[] = []
  for (const project of projects) {
    // By id only, so that Claude Desktop sources match as well as config folders.
    const sessions = project.sessions.filter(session => session.source?.id === sourceId)
    const anchors = (project.subagentAnchors ?? []).filter(anchor => anchor.source?.id === sourceId)
    if (sessions.length === 0 && anchors.length === 0) continue
    filtered.push(summarizeProject(project.project, project.projectPath, sessions, anchors))
  }
  return filtered.sort((a, b) => b.totalCostUSD - a.totalCostUSD)
}

export function filterProjectsByDateRange(projects: ProjectSummary[], dateRange: DateRange): ProjectSummary[] {
  const sliceStartMs = dateRange.start.getTime()
  const filtered: ProjectSummary[] = []
  for (const project of projects) {
    const sessions: SessionSummary[] = []
    const anchors: SessionSummary[] = [...(project.subagentAnchors ?? [])]
    const survivingIdentities = new Set<string>()
    for (const session of project.sessions) {
      const turns = session.turns.filter(turn => turnIsInDateRange(turn, dateRange))
      if (turns.length === 0) {
        if (isSpawnParent(session)) anchors.push(session)
        continue
      }
      const rebuilt = buildSessionSummary(
        session.sessionId,
        session.project,
        turns,
        session.mcpInventory,
        session.source,
      )
      carryLinkageFields(rebuilt, session)
      applyRecomputedRangeStart(rebuilt, session, sliceStartMs)
      survivingIdentities.add(sessionIdentity(session))
      sessions.push(rebuilt)
    }
    const dedupedAnchors = dedupeAnchors(anchors, survivingIdentities)
    if (sessions.length === 0 && dedupedAnchors.length === 0) continue
    filtered.push(summarizeProject(project.project, project.projectPath, sessions, dedupedAnchors))
  }
  return filtered.sort((a, b) => b.totalCostUSD - a.totalCostUSD)
}

// The daily backfill reads this so it never finalizes history from a partial cache.
let sessionHydrationComplete = false
export function isSessionHydrationComplete(): boolean {
  return sessionHydrationComplete
}

const parseAllSessionsWithReads = Effect.fnUntraced(function* (
  dateRange?: DateRange,
  providerFilter?: string,
  onDelta?: DeltaHandler,
  onUnparsed?: (provider: string, count: number) => void,
  services: ProviderScanServices = {},
): Effect.fn.Return<ProjectSummary[], Error, AppConfig | HttpFetch | FileSystem.FileSystem> {
  const { paths } = yield* AppConfig
  const pricing = services.pricing ?? captureScanPricing(paths)
  const gatewayEnabled = services.gatewayEnabled ?? (yield* AppConfig).secrets.vercelGatewayApiKey !== null
  const fetchGatewayReport =
    services.fetchGatewayReport ??
    (yield* Effect.gen(function* () {
      const config = yield* AppConfig
      const http = yield* HttpFetch
      return (range: DateRange) =>
        fetchVercelGatewayReportEffect(range).pipe(
          Effect.provideService(AppConfig, config),
          Effect.provideService(HttpFetch, http),
        )
    }))
  const context: ProviderScanContext = {
    ...services,
    gatewayEnabled,
    fetchGatewayReport,
    pricing,
  }
  const pricedDelta: DeltaHandler | undefined = onDelta ? delta => onDelta(delta, pricing) : undefined
  const key = cacheKey(dateRange, providerFilter, paths)
  const cached = sessionCache.get(key)
  if (cached) {
    const nowMs = yield* Clock.currentTimeMillis
    if (nowMs - cached.ts < CACHE_TTL_MS) return cached.data
  }

  let diskCache = yield* loadCacheEffect()
  yield* cleanupOrphanedTempFilesEffect()

  // Tests completeness, not emptiness: a partial cache left by an interrupted scan must stay under the lock, or two
  // processes race their writes. Only an optimization: in doubt it proceeds without the lock.
  if (!isCacheComplete(diskCache)) {
    return yield* Effect.uninterruptibleMask(restore =>
      restore(beginColdHydrationEffect(true)).pipe(
        Effect.flatMap(hydration =>
          restore(
            Effect.gen(function* () {
              if (hydration.waited) diskCache = yield* loadCacheEffect()
              return yield* runParseEffect(
                key,
                diskCache,
                dateRange,
                providerFilter,
                { isCold: !isCacheComplete(diskCache) },
                pricedDelta,
                onUnparsed,
                context,
              )
            }),
          ).pipe(Effect.onExit(() => hydration.release)),
        ),
      ),
    )
  }

  // Loaded before the lock: if the lock cannot be taken, this complete snapshot is served unchanged.
  const priorSnapshot = diskCache
  return yield* coordinateCacheRefreshEffect({
    priorSnapshot,
    loadLatest: loadCacheEffect,
    isRefreshFallbackError: error =>
      error instanceof RefreshFenceLostError || error instanceof RefreshPublicationUnavailableError,
    parse: (cache, options) =>
      runParseEffect(key, cache, dateRange, providerFilter, options, pricedDelta, onUnparsed, context),
  })
})

/** Each parse gets its own provider read caches. */
export const parseAllSessionsEffect = Effect.fn('Parser.parseAllSessionsEffect')(function* (
  ...args: Parameters<typeof parseAllSessionsWithReads>
) {
  const quickdeskReads = yield* createQuickdeskScanData()
  const devinReads = yield* createDevinScanReads()
  const kiroReads = yield* createKiroScanReads()
  return yield* parseAllSessionsWithReads(...args).pipe(
    Effect.provideService(QuickdeskScanReads, quickdeskReads),
    Effect.provideService(DevinScanReads, devinReads),
    Effect.provideService(KiroScanReads, kiroReads),
  )
})

class RefreshFenceLostError extends Error {}
class RefreshPublicationUnavailableError extends Error {}

type RunParseOptions = {
  isCold?: boolean
  readOnly?: boolean
  refreshLock?: RefreshLockHandle
}

const runParseEffect = Effect.fnUntraced(function* (
  key: string,
  diskCache: SessionCache,
  dateRange?: DateRange,
  providerFilter?: string,
  options: RunParseOptions = {},
  onDelta?: DeltaHandler,
  onUnparsed?: (provider: string, count: number) => void,
  context: ProviderScanContext = {},
): Effect.fn.Return<ProjectSummary[], Error, AppConfig | FileSystem.FileSystem> {
  const { isCold = false, readOnly = false, refreshLock } = options
  const { paths } = yield* AppConfig
  const seenMsgIds = new Set<string>()
  const seenKeys = new Set<string>()
  const allSources = yield* discoverAllSessionsEffect(providerFilter, undefined, context)

  const claudeSources = allSources.filter(s => s.provider === 'claude')
  const nonClaudeSources = allSources.filter(s => s.provider !== 'claude')

  const providerGroups = new Map<string, SessionSource[]>()
  for (const source of nonClaudeSources) {
    const existing = providerGroups.get(source.provider) ?? []
    existing.push(source)
    providerGroups.set(source.provider, existing)
  }

  // Saves partial progress so that an interrupted cold scan resumes warm.
  let lastSaveAt = yield* Clock.currentTimeMillis
  const saveProgress = Effect.fnUntraced(function* (): Effect.fn.Return<
    void,
    Error,
    AppConfig | FileSystem.FileSystem
  > {
    if (!isCold || readOnly) return
    if (!(diskCache as { _dirty?: boolean })._dirty) return
    const nowMs = yield* Clock.currentTimeMillis
    if (nowMs - lastSaveAt < PROGRESS_SAVE_THROTTLE_MS) return
    lastSaveAt = nowMs
    yield* saveCacheEffect(diskCache).pipe(Effect.catch(() => Effect.void))
  })

  emitScanProgress(
    {
      kind: 'providers',
      cold: isCold,
      providers: [...(claudeSources.length > 0 ? ['claude'] : []), ...providerGroups.keys()],
    },
    paths,
  )

  const claudeDirs = claudeSources.map(s => ({
    path: s.path,
    name: s.project,
    source:
      s.sourceId && s.sourceLabel && s.sourcePath && s.sourceKind
        ? { id: s.sourceId, label: s.sourceLabel, path: s.sourcePath, kind: s.sourceKind }
        : undefined,
  }))
  if (claudeSources.length > 0) emitScanProgress({ kind: 'provider', provider: 'claude', state: 'start' }, paths)
  let claudeProjects: ProjectSummary[] = []
  const claudeResult = yield* Effect.result(
    scanProjectDirsEffect(
      claudeDirs,
      seenMsgIds,
      diskCache,
      dateRange,
      saveProgress,
      readOnly,
      onDelta,
      context.pricing ?? captureScanPricing(paths),
    ),
  )
  if (claudeResult._tag === 'Success') {
    claudeProjects = claudeResult.success
    if (claudeSources.length > 0)
      emitScanProgress({ kind: 'provider', provider: 'claude', state: 'done', files: claudeSources.length }, paths)
  } else {
    const err = claudeResult.failure
    if (!isPermissionError(err)) return yield* Effect.fail(err)
    queueLogRecord({
      logEvent: 'scan.file-error',
      level: 'warn',
      fields: { op: 'scan', provider: 'claude', code: 'denied' },
    })
    emitScanProgress({ kind: 'provider', provider: 'claude', state: 'skipped' }, paths)
  }

  const otherProjects: ProjectSummary[] = []
  for (const [providerName, sources] of providerGroups) {
    emitScanProgress({ kind: 'provider', provider: providerName, state: 'start' }, paths)
    const providerResult = yield* Effect.result(
      parseProviderSourcesEffect(
        providerName,
        sources,
        seenKeys,
        diskCache,
        dateRange,
        readOnly,
        onDelta,
        onUnparsed,
        context,
      ),
    )
    if (providerResult._tag === 'Success') {
      const projects = providerResult.success
      emitScanProgress({ kind: 'provider', provider: providerName, state: 'done', files: sources.length }, paths)
      otherProjects.push(...projects)
    } else {
      const err = providerResult.failure
      // Any other error is a bug and aborts the scan.
      if (!isPermissionError(err)) return yield* Effect.fail(err)
      queueLogRecord({
        logEvent: 'scan.file-error',
        level: 'warn',
        fields: { op: 'scan', provider: providerName, code: 'denied' },
      })
      emitScanProgress({ kind: 'provider', provider: providerName, state: 'skipped' }, paths)
    }
    yield* saveProgress()
  }

  // Durable providers with no source left still need their orphan pass, or past totals would drop.
  const processedProviders = new Set(providerGroups.keys())
  for (const providerName of Object.keys(diskCache.providers)) {
    if (processedProviders.has(providerName)) continue
    if (providerFilter && providerFilter !== 'all' && providerFilter !== providerName) continue
    const section = diskCache.providers[providerName]
    if (!section || Object.keys(section.files).length === 0) continue
    // Either check avoids loading the provider module.
    if (!section.durable && !DURABLE_PROVIDER_NAMES.has(providerName)) continue
    const projects = yield* parseProviderSourcesEffect(
      providerName,
      [],
      seenKeys,
      diskCache,
      dateRange,
      readOnly,
      onDelta,
      onUnparsed,
      context,
    )
    otherProjects.push(...projects)
  }

  // Saved even when nothing else changed; otherwise the cache would be treated as cold on every launch.
  const wasComplete = isCacheComplete(diskCache)
  if (!readOnly && !wasComplete) diskCache.complete = true
  if (!readOnly && ((diskCache as { _dirty?: boolean })._dirty || !wasComplete)) {
    const publication = yield* Effect.result(
      saveCacheEffect(diskCache, refreshLock ? () => refreshLock.verifyStillOwnerEffect : undefined),
    )
    if (publication._tag === 'Failure') {
      const err = publication.failure
      if (isScanAbortedError(err)) return yield* err
      if (refreshLock) return yield* Effect.fail(new RefreshPublicationUnavailableError())
      return yield* Effect.fail(err)
    }
    if (!publication.success) return yield* Effect.fail(new RefreshFenceLostError())
  }

  // Codex drops the leading slash and does not set `projectPath`, so its worktrees are resolved here before
  // merging.
  const resolvedOtherProjects = yield* Effect.forEach(otherProjects, p =>
    Effect.gen(function* () {
      const absPath =
        p.projectPath.startsWith('/') || p.projectPath.startsWith('\\') ? p.projectPath : '/' + p.projectPath
      const canonical = yield* resolveCanonicalProjectPathEffect(absPath)
      if (!canonical.isWorktree && canonical.path === absPath.replace(/[/\\]+$/, '')) return p
      return { ...p, project: projectNameFromPath(canonical.path, p.project), projectPath: canonical.path }
    }),
  )

  const mergedMap = mergeProjectsByCrossProviderKey([...claudeProjects, ...resolvedOtherProjects])

  // The merge keeps the first provider's proxied amount, so it is derived again from the merged total.
  for (const p of mergedMap.values()) {
    p.totalProxiedCostUSD = isProxiedPath(p.projectPath) ? p.totalCostUSD : 0
  }

  const result = Array.from(mergedMap.values()).sort((a, b) => b.totalCostUSD - a.totalCostUSD)
  correlateCrossProviderPrSessions(result)
  const cachedAtMs = yield* Clock.currentTimeMillis
  cachePut(key, result, cachedAtMs)
  sessionHydrationComplete = true
  return result
})
