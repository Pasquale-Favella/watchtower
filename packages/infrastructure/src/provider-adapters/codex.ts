import type { DateRange, ToolCall } from '@watchtower/core/domain/observations/types'
import { billableOutputTokens } from '@watchtower/core/ingestion/normalization/billable-output'
import { normalizeContentBlocks } from '@watchtower/core/ingestion/parsers/content-utils'
import { estimateTokensFromChars } from '@watchtower/core/ingestion/parsers/token-estimate'
import { catchUnlessScanAborted } from '@watchtower/core/ingestion/reconciliation/scan-control'
import * as Effect from 'effect/Effect'
import * as FileSystem from 'effect/FileSystem'
import * as Scope from 'effect/Scope'
import * as Stream from 'effect/Stream'
import { createReadStream } from 'fs'
import { readdir, stat } from 'fs/promises'
import { basename, join } from 'path'

import { type AppConfig, resolveAppPaths } from '../config/app-config.js'
import { type AppPaths, resolveCodexHome } from '../config/environment.js'
import {
  getCachedCodexProjectEffect,
  lookupCachedCodexResultsEffect,
  writeCachedCodexResultsEffect,
} from '../ingestion/codex-cache.js'
import { readSessionLinesStream } from '../ingestion/fs-utils.js'
import { captureScanPricing } from '../pricing/models.js'
import type {
  ParsedProviderCall,
  ProbeRoot,
  Provider,
  ProviderScanContext,
  SessionParser,
  SessionSource,
} from './types.js'

const modelDisplayNames: Record<string, string> = {
  'codex-auto-review': 'Codex Auto Review',
  'gpt-5.5': 'GPT-5.5',
  'gpt-5.4-mini': 'GPT-5.4 Mini',
  'gpt-5.4': 'GPT-5.4',
  'gpt-5.3-codex-spark': 'GPT-5.3 Codex Spark',
  'gpt-5.3-codex': 'GPT-5.3 Codex',
  'gpt-5.2-low': 'GPT-5.2 Low',
  'gpt-5.2': 'GPT-5.2',
  'gpt-5': 'GPT-5',
  'gpt-4o-mini': 'GPT-4o Mini',
  'gpt-4o': 'GPT-4o',
}

// Longest first, so an unlisted minor version falls through to its raw id instead of matching the base model.
const modelDisplayEntries = Object.entries(modelDisplayNames).sort((a, b) => b[0].length - a[0].length)

const toolNameMap: Record<string, string> = {
  exec_command: 'Bash',
  read_file: 'Read',
  write_file: 'Edit',
  apply_diff: 'Edit',
  apply_patch: 'Edit',
  spawn_agent: 'Agent',
  close_agent: 'Agent',
  wait_agent: 'Agent',
  read_dir: 'Glob',
}

// Codex logs an MCP call made through `mcp-cli [options] call <server> <tool>` as a plain exec_command, so the tool
// is recovered from the command text.
// The lookbehind rejects names like `foo-mcp-cli`; the middle group skips options without crossing a shell
// separator. A command that only mentions the phrase also matches, which is accepted.
const MCP_CLI_CALL = /(?<![\w.-])mcp-cli(?:\s+(?!call\b)[^\s;|&]+)*\s+call\s+(\S+)\s+(\S+)/
function mcpToolFromShellCommand(command: unknown): string | null {
  const text =
    typeof command === 'string'
      ? command
      : Array.isArray(command)
        ? command.filter(x => typeof x === 'string').join(' ')
        : ''
  if (!text) return null
  const m = MCP_CLI_CALL.exec(text)
  if (!m) return null
  const serverMatch = m[1]
  const toolMatch = m[2]
  if (!serverMatch || !toolMatch) return null
  const server = serverMatch.replace(/['"]/g, '')
  const tool = toolMatch.replace(/['"]/g, '')
  if (!server || !tool) return null
  return `mcp__${server}__${tool}`
}

// Counts only: the diff text is never stored.
export function countUnifiedDiffLoc(diff: unknown): { added: number; removed: number } {
  let added = 0
  let removed = 0
  if (typeof diff !== 'string') return { added, removed }
  for (const line of diff.split('\n')) {
    if (line.startsWith('+') && !line.startsWith('+++')) added++
    else if (line.startsWith('-') && !line.startsWith('---')) removed++
  }
  return { added, removed }
}

type CodexEntry = {
  type: string
  timestamp?: string
  payload?: {
    type?: string
    role?: string
    cwd?: string
    model_provider?: string
    originator?: string
    session_id?: string
    forked_from_id?: string
    model?: string
    name?: string
    content?: Array<{ type?: string; text?: string }>
    info?: {
      model?: string
      model_name?: string
      last_token_usage?: CodexTokenUsage
      total_token_usage?: CodexTokenUsage
    }
  }
}

type CodexTokenUsage = {
  input_tokens?: number
  cached_input_tokens?: number
  output_tokens?: number
  reasoning_output_tokens?: number
  total_tokens?: number
}

const RAW_HEAD_BYTES = 64 * 1024
const LARGE_TEXT_CAP = 2000

function sanitizeProject(cwd: string): string {
  return cwd.replace(/^[/\\]+/, '').replace(/[/\\]/g, '-')
}

// Real session_meta lines are about 22-27 KB; the cap bounds memory when a corrupt file has no newline.
const FIRST_LINE_READ_CAP = 1024 * 1024

function toError(cause: unknown): Error {
  return cause instanceof Error ? cause : new Error(String(cause))
}

const readFirstLine = Effect.fn('readCodexFirstLine')(function* (
  filePath: string,
): Effect.fn.Return<CodexEntry | null, Error, Scope.Scope> {
  const resource = yield* Effect.acquireRelease(
    Effect.try({
      try: () => {
        const stream = createReadStream(filePath, {
          start: 0,
          end: FIRST_LINE_READ_CAP - 1,
        })
        // A late stream error must not become an unhandled event while the scope closes the reader.
        stream.on('error', () => {})
        return { stream, iterator: stream[Symbol.asyncIterator]() }
      },
      catch: toError,
    }),
    resource =>
      Effect.promise(async () => {
        if (!resource.stream.closed) {
          const closed = new Promise<void>(resolve => resource.stream.once('close', resolve))
          resource.stream.destroy()
          await closed
        }
        await resource.iterator.return?.()
      }),
  )

  const firstLine = yield* Effect.gen(function* () {
    let bytes = Buffer.alloc(0)
    while (bytes.length < FIRST_LINE_READ_CAP) {
      const next = yield* Effect.tryPromise({ try: () => resource.iterator.next(), catch: toError })
      if (next.done) break
      const chunk = next.value as Buffer
      const newline = chunk.indexOf(0x0a)
      const part = newline === -1 ? chunk : chunk.subarray(0, newline)
      const remaining = FIRST_LINE_READ_CAP - bytes.length
      bytes = Buffer.concat([bytes, part.subarray(0, remaining)])
      if (newline !== -1 || part.length > remaining) break
    }
    return bytes.toString('utf-8').replace(/\r$/, '')
  })
  if (!firstLine.trim()) return null
  try {
    return JSON.parse(firstLine) as CodexEntry
  } catch {
    return null
  }
})

const isValidCodexSession = Effect.fn('isValidCodexSession')(function* (
  filePath: string,
): Effect.fn.Return<{ valid: boolean; meta?: CodexEntry }, Error, Scope.Scope> {
  const entry = yield* readFirstLine(filePath).pipe(catchUnlessScanAborted(() => Effect.succeed(null)))
  if (!entry) return { valid: false }
  const valid =
    entry.type === 'session_meta' &&
    typeof entry.payload?.originator === 'string' &&
    entry.payload.originator.toLowerCase().startsWith('codex')
  return { valid, meta: valid ? entry : undefined }
})

function getRawJsonStringField(head: string, field: string): string | undefined {
  const re = new RegExp(`"${field}"\\s*:\\s*"((?:\\\\.|[^"\\\\])*)"`)
  const match = re.exec(head)
  if (!match) return undefined
  try {
    return JSON.parse(`"${match[1]}"`) as string
  } catch {
    return match[1]
  }
}

function payloadHead(head: string): string {
  const idx = head.indexOf('"payload"')
  return idx === -1 ? head : head.slice(idx)
}

function countJsonStringBytes(source: Buffer, valueStart: number): number {
  let count = 0
  for (let i = valueStart; i < source.length; i++) {
    const ch = source[i]
    if (ch === 0x5c) {
      i++
      count++
      continue
    }
    if (ch === 0x22) return count
    count++
  }
  return count
}

function extractFirstJsonText(source: Buffer, cap = LARGE_TEXT_CAP): string {
  const key = Buffer.from('"text"')
  const idx = source.indexOf(key)
  if (idx === -1) return ''
  const colon = source.indexOf(0x3a, idx + key.length)
  if (colon === -1) return ''
  const qStart = source.indexOf(0x22, colon + 1)
  if (qStart === -1) return ''
  const chunks: number[] = []
  for (let i = qStart + 1; i < source.length && chunks.length < cap; i++) {
    const ch = source[i]
    if (ch === 0x5c) {
      const next = source[++i]
      if (next === 0x6e) chunks.push(0x0a)
      else if (next === 0x72) chunks.push(0x0d)
      else if (next === 0x74) chunks.push(0x09)
      else if (next !== undefined) chunks.push(next)
      continue
    }
    if (ch === 0x22) break
    chunks.push(ch)
  }
  return Buffer.from(chunks).toString('utf-8')
}

function countFirstJsonText(source: Buffer): number {
  const key = Buffer.from('"text"')
  const idx = source.indexOf(key)
  if (idx === -1) return 0
  const colon = source.indexOf(0x3a, idx + key.length)
  if (colon === -1) return 0
  const qStart = source.indexOf(0x22, colon + 1)
  if (qStart === -1) return 0
  return countJsonStringBytes(source, qStart + 1)
}

function parseCodexLine(line: string | Buffer): CodexEntry | null {
  if (typeof line === 'string') {
    const trimmed = line.trim()
    if (!trimmed) return null
    try {
      return JSON.parse(trimmed) as CodexEntry
    } catch {
      return null
    }
  }

  if (line.length === 0) return null
  const head = line.subarray(0, RAW_HEAD_BYTES).toString('utf-8')
  const type = getRawJsonStringField(head, 'type')
  if (!type) return null
  const pHead = payloadHead(head)
  const payloadType = getRawJsonStringField(pHead, 'type')
  const role = getRawJsonStringField(pHead, 'role')

  const entry: CodexEntry = {
    type,
    timestamp: getRawJsonStringField(head, 'timestamp'),
    payload: {
      type: payloadType,
      role,
      cwd: getRawJsonStringField(pHead, 'cwd'),
      model_provider: getRawJsonStringField(pHead, 'model_provider'),
      originator: getRawJsonStringField(pHead, 'originator'),
      session_id: getRawJsonStringField(pHead, 'session_id'),
      forked_from_id: getRawJsonStringField(pHead, 'forked_from_id'),
      model: getRawJsonStringField(pHead, 'model'),
      name: getRawJsonStringField(pHead, 'name'),
    },
  }
  const payload = entry.payload
  if (!payload) return entry

  if (type === 'response_item' && payloadType === 'message' && role === 'user') {
    payload.content = [{ type: 'input_text', text: extractFirstJsonText(line) }]
  } else if (type === 'response_item' && payloadType === 'message' && role === 'assistant') {
    payload.content = [{ type: 'output_text', text: 'x'.repeat(Math.min(countFirstJsonText(line), LARGE_TEXT_CAP)) }]
  }

  return entry
}

const statForDiscovery = Effect.fn('codexDiscoveryStat')(function* (
  filePath: string,
): Effect.fn.Return<boolean, Error> {
  const result = yield* Effect.uninterruptible(
    Effect.result(Effect.tryPromise({ try: () => stat(filePath), catch: toError })),
  )
  return result._tag === 'Success' && result.success.isFile()
})

const discoverSessionFile = Effect.fn('discoverCodexSessionFile')(function* (
  filePath: string,
): Effect.fn.Return<SessionSource | null, Error, FileSystem.FileSystem | AppConfig> {
  if (!(yield* statForDiscovery(filePath))) return null

  const cachedProject = yield* getCachedCodexProjectEffect(filePath)
  if (cachedProject) return { path: filePath, project: cachedProject, provider: 'codex' }

  const { valid, meta } = yield* Effect.scoped(isValidCodexSession(filePath))
  if (!valid || !meta) return null

  const cwd = meta.payload?.cwd ?? 'unknown'
  const workingDirectory = cwd !== 'unknown' && cwd.trim() ? cwd : undefined
  return {
    path: filePath,
    project: sanitizeProject(cwd),
    provider: 'codex',
    ...(workingDirectory ? { workingDirectory } : {}),
  }
})

const readdirOrEmpty = Effect.fn('codexDiscoveryReaddir')(function* (path: string): Effect.fn.Return<string[], Error> {
  const result = yield* Effect.uninterruptible(
    Effect.result(Effect.tryPromise({ try: () => readdir(path), catch: toError })),
  )
  return result._tag === 'Success' ? result.success : []
})

const discoverSessionsInDir = Effect.fn('discoverCodexSessionsInDir')(function* (
  codexDir: string,
): Effect.fn.Return<SessionSource[], Error, FileSystem.FileSystem | AppConfig> {
  const sources: SessionSource[] = []
  const years = yield* readdirOrEmpty(join(codexDir, 'sessions'))

  for (const year of years) {
    if (!/^\d{4}$/.test(year)) continue
    const months = yield* readdirOrEmpty(join(codexDir, 'sessions', year))
    for (const month of months) {
      if (!/^\d{2}$/.test(month)) continue
      const days = yield* readdirOrEmpty(join(codexDir, 'sessions', year, month))
      for (const day of days) {
        if (!/^\d{2}$/.test(day)) continue
        const dayDir = join(codexDir, 'sessions', year, month, day)
        const files = yield* readdirOrEmpty(dayDir)
        for (const file of files) {
          if (!file.startsWith('rollout-') || !file.endsWith('.jsonl')) continue
          const source = yield* discoverSessionFile(join(dayDir, file))
          if (source) sources.push(source)
        }
      }
    }
  }

  const archivedDir = join(codexDir, 'archived_sessions')
  const archivedFiles = yield* readdirOrEmpty(archivedDir)
  for (const file of archivedFiles) {
    if (!file.startsWith('rollout-') || !file.endsWith('.jsonl')) continue
    const source = yield* discoverSessionFile(join(archivedDir, file))
    if (source) sources.push(source)
  }

  return sources
})

function resolveModel(info: CodexEntry['payload'], sessionModel?: string): string {
  return info?.model ?? info?.info?.model ?? info?.info?.model_name ?? sessionModel ?? 'gpt-5'
}

function createParser(
  source: SessionSource,
  seenKeys: Set<string>,
  context?: ProviderScanContext,
): SessionParser<FileSystem.FileSystem | AppConfig> {
  const pricing = context?.pricing ?? captureScanPricing()
  const parseStream = (): Stream.Stream<ParsedProviderCall, Error, FileSystem.FileSystem | AppConfig> =>
    Stream.scoped(
      Stream.unwrap(
        Effect.gen(function* () {
          const lookup = yield* lookupCachedCodexResultsEffect(source.path)
          const cached = lookup.calls
          if (cached) {
            return Stream.fromIterable(cached).pipe(
              Stream.rechunk(1),
              Stream.filterEffect(call =>
                Effect.try({
                  try: () => {
                    if (seenKeys.has(call.deduplicationKey)) return false
                    seenKeys.add(call.deduplicationKey)
                    return true
                  },
                  catch: toError,
                }),
              ),
            )
          }

          const fp = lookup.fingerprint
          if (!fp) return Stream.empty

          let sessionModel: string | undefined
          let sessionId = ''
          let sessionCwd: string | undefined
          let forkedFromId = ''
          let forkCutoff = ''
          // `null`, not 0: a session that never reports a cumulative total shows 0 on every event, and its first
          // event must not look like a duplicate.
          let prevCumulativeTotal: number | null = null
          let prevInput = 0
          let prevCached = 0
          let prevOutput = 0
          let prevReasoning = 0
          let pendingTools: string[] = []
          let pendingToolSequence: ToolCall[][] = []
          let pendingUserMessage = ''
          // Bounded text, used only to look for PR URLs.
          let pendingAssistantText = ''
          let pendingOutputChars = 0
          // Accumulated over the turn and attached to its call.
          let pendingLocAdded = 0
          let pendingLocRemoved = 0
          let pendingEditFailed = 0
          let estCounter = 0
          let turnCounter = 0
          let currentTurnId = `${sessionId}:t0`
          let sawAnyLine = false
          const results: ParsedProviderCall[] = []

          const processLine = (rawLine: string | Buffer): void => {
            const entry = parseCodexLine(rawLine)
            if (!entry) return

            if (entry.type === 'session_meta') {
              sessionId = entry.payload?.session_id ?? basename(source.path, '.jsonl')
              sessionCwd = entry.payload?.cwd ?? sessionCwd
              forkedFromId = entry.payload?.forked_from_id ?? ''
              if (forkedFromId && entry.timestamp) {
                forkCutoff = new Date(new Date(entry.timestamp).getTime() + 5000).toISOString()
              }
              sessionModel = entry.payload?.model ?? sessionModel
              return
            }

            if (entry.type === 'turn_context' && entry.payload?.model) {
              sessionModel = entry.payload.model
              return
            }

            if (entry.type === 'response_item' && entry.payload?.type === 'function_call') {
              const rawName = entry.payload.name ?? ''
              const mapped = toolNameMap[rawName] ?? rawName
              pendingTools.push(mapped)
              const call: ToolCall = { tool: mapped }
              const rawArgs = (entry.payload as Record<string, unknown>)['arguments']
              const args =
                typeof rawArgs === 'string'
                  ? (() => {
                      try {
                        return JSON.parse(rawArgs) as Record<string, unknown>
                      } catch {
                        return null
                      }
                    })()
                  : typeof rawArgs === 'object' && rawArgs
                    ? (rawArgs as Record<string, unknown>)
                    : null
              if (args) {
                const fp = args['file_path'] ?? args['path']
                if (typeof fp === 'string') call.file = fp
                const cmd = args['command'] ?? args['cmd']
                if (typeof cmd === 'string') call.command = cmd
                // The exec also counts as Bash above.
                const mcpTool = mcpToolFromShellCommand(cmd)
                if (mcpTool) {
                  pendingTools.push(mcpTool)
                  pendingToolSequence.push([{ tool: mcpTool }])
                }
              }
              pendingToolSequence.push([call])
              return
            }

            if (entry.type === 'event_msg' && entry.payload?.type === 'patch_apply_end') {
              pendingTools.push('Edit')
              const p = entry.payload as Record<string, unknown>
              const changes = p['changes']
              const changesObj = typeof changes === 'object' && changes ? (changes as Record<string, unknown>) : {}
              const filePaths = Object.keys(changesObj)
              if (filePaths.length > 0) {
                for (const fp of filePaths) {
                  pendingToolSequence.push([{ tool: 'Edit', file: fp }])
                  const diff = (changesObj[fp] as Record<string, unknown> | undefined)?.['unified_diff']
                  const loc = countUnifiedDiffLoc(diff)
                  pendingLocAdded += loc.added
                  pendingLocRemoved += loc.removed
                }
              } else {
                pendingToolSequence.push([{ tool: 'Edit' }])
              }
              // A missing `success` counts as ok.
              if (p['success'] === false) pendingEditFailed++
              return
            }

            // Recent Codex reports MCP calls with this event instead of a `function_call` item.
            if (entry.type === 'event_msg' && entry.payload?.type === 'mcp_tool_call_end') {
              const inv = (entry.payload as Record<string, unknown>)['invocation'] as
                Record<string, unknown> | undefined
              const server = typeof inv?.['server'] === 'string' ? (inv['server'] as string) : ''
              const tool = typeof inv?.['tool'] === 'string' ? (inv['tool'] as string) : ''
              if (server && tool) {
                const name = `mcp__${server}__${tool}`
                pendingTools.push(name)
                pendingToolSequence.push([{ tool: name }])
              }
              return
            }

            if (entry.type === 'response_item' && entry.payload?.type === 'message' && entry.payload?.role === 'user') {
              const texts = normalizeContentBlocks(entry.payload.content)
                .filter(c => c.type === 'input_text')
                .map(c => c.text ?? '')
                .filter(Boolean)
              if (texts.length > 0) {
                pendingUserMessage = texts.join(' ').slice(0, 500)
                currentTurnId = `${sessionId}:t${++turnCounter}`
              }
              return
            }

            if (
              entry.type === 'response_item' &&
              entry.payload?.type === 'message' &&
              entry.payload?.role === 'assistant'
            ) {
              const texts = normalizeContentBlocks(entry.payload.content)
                .filter(c => c.type === 'output_text' || c.type === 'text')
                .map(c => c.text ?? '')
              pendingOutputChars += texts.join('').length
              if (pendingAssistantText.length < 2000) {
                pendingAssistantText = (pendingAssistantText + texts.join(' ')).slice(0, 2000)
              }
              return
            }

            if (entry.type === 'event_msg' && entry.payload?.type === 'token_count') {
              // A forked session replays its parent's history with timestamps within 5 s of the fork.
              if (forkCutoff && entry.timestamp && entry.timestamp < forkCutoff) return
              const info = entry.payload.info
              if (!info) {
                if (pendingOutputChars === 0 && pendingUserMessage.length === 0) return
                const estInput = estimateTokensFromChars(pendingUserMessage.length)
                const estOutput = estimateTokensFromChars(pendingOutputChars)
                if (estInput === 0 && estOutput === 0) return

                const model = sessionModel ?? 'gpt-5'
                const timestamp = entry.timestamp ?? ''
                const dedupKey = `codex:${sessionId}:${timestamp}:est${estCounter++}`

                if (seenKeys.has(dedupKey)) {
                  pendingTools = []
                  pendingToolSequence = []
                  pendingUserMessage = ''
                  pendingAssistantText = ''
                  pendingOutputChars = 0
                  pendingLocAdded = 0
                  pendingLocRemoved = 0
                  pendingEditFailed = 0
                  return
                }
                seenKeys.add(dedupKey)

                const costUSD = pricing.calculateCost(model, estInput, estOutput, 0, 0, 0)

                results.push({
                  provider: 'codex',
                  model,
                  inputTokens: estInput,
                  outputTokens: estOutput,
                  cacheCreationInputTokens: 0,
                  cacheReadInputTokens: 0,
                  cachedInputTokens: 0,
                  reasoningTokens: 0,
                  webSearchRequests: 0,
                  costUSD,
                  costIsEstimated: true,
                  tools: pendingTools,
                  bashCommands: [],
                  timestamp,
                  speed: 'standard',
                  deduplicationKey: dedupKey,
                  turnId: currentTurnId,
                  toolSequence: pendingToolSequence.length > 0 ? pendingToolSequence : undefined,
                  userMessage: pendingUserMessage,
                  ...(pendingAssistantText ? { assistantText: pendingAssistantText } : {}),
                  sessionId,
                  ...(sessionCwd ? { projectPath: sessionCwd, workingDirectory: sessionCwd } : {}),
                  ...(pendingLocAdded ? { locAdded: pendingLocAdded } : {}),
                  ...(pendingLocRemoved ? { locRemoved: pendingLocRemoved } : {}),
                  ...(pendingEditFailed ? { editFailed: pendingEditFailed } : {}),
                })

                pendingTools = []
                pendingToolSequence = []
                pendingUserMessage = ''
                pendingAssistantText = ''
                pendingOutputChars = 0
                pendingLocAdded = 0
                pendingLocRemoved = 0
                pendingEditFailed = 0
                return
              }

              const cumulativeTotal = info.total_token_usage?.total_tokens ?? 0
              // Compared even at 0, or repeated events without a cumulative total would count twice.
              if (prevCumulativeTotal !== null && cumulativeTotal === prevCumulativeTotal) return
              prevCumulativeTotal = cumulativeTotal

              const last = info.last_token_usage
              let inputTokens = 0
              let cachedInputTokens = 0
              let outputTokens = 0
              let reasoningTokens = 0

              if (last) {
                inputTokens = last.input_tokens ?? 0
                cachedInputTokens = last.cached_input_tokens ?? 0
                outputTokens = last.output_tokens ?? 0
                reasoningTokens = last.reasoning_output_tokens ?? 0
              } else if (cumulativeTotal > 0) {
                const total = info.total_token_usage
                if (!total) return
                inputTokens = (total.input_tokens ?? 0) - prevInput
                cachedInputTokens = (total.cached_input_tokens ?? 0) - prevCached
                outputTokens = (total.output_tokens ?? 0) - prevOutput
                reasoningTokens = (total.reasoning_output_tokens ?? 0) - prevReasoning
              }

              // Always track the cumulative totals, even when `last` was used, or the next fallback delta starts
              // from a stale baseline and double-counts.
              const total = info.total_token_usage
              if (total) {
                prevInput = total.input_tokens ?? 0
                prevCached = total.cached_input_tokens ?? 0
                prevOutput = total.output_tokens ?? 0
                prevReasoning = total.reasoning_output_tokens ?? 0
              }

              const totalTokens = inputTokens + cachedInputTokens + outputTokens + reasoningTokens
              if (totalTokens === 0) return

              // OpenAI includes cached tokens in input_tokens; `inputTokens` here means non-cached only.
              const uncachedInputTokens = Math.max(0, inputTokens - cachedInputTokens)

              const model = resolveModel(entry.payload, sessionModel)
              const timestamp = entry.timestamp ?? ''
              // A fork's replayed events must collide with the parent's, so the key uses the parent id. The
              // cumulative breakdown keeps real work with an equal total distinct.
              // Cumulative figures, not deltas: the 5 s cutoff makes a fork's deltas differ from the parent's.
              const dedupKey = `codex:${forkedFromId || sessionId}:${cumulativeTotal}:${total?.input_tokens ?? 0}:${total?.cached_input_tokens ?? 0}:${total?.output_tokens ?? 0}:${total?.reasoning_output_tokens ?? 0}`

              if (seenKeys.has(dedupKey)) return
              seenKeys.add(dedupKey)

              const costUSD = pricing.calculateCost(
                model,
                uncachedInputTokens,
                // `reasoning_output_tokens` is already part of `output_tokens`.
                billableOutputTokens('codex', outputTokens, reasoningTokens),
                0,
                cachedInputTokens,
                0,
              )

              results.push({
                provider: 'codex',
                model,
                inputTokens: uncachedInputTokens,
                outputTokens,
                cacheCreationInputTokens: 0,
                cacheReadInputTokens: cachedInputTokens,
                cachedInputTokens,
                reasoningTokens,
                webSearchRequests: 0,
                costUSD,
                tools: pendingTools,
                bashCommands: [],
                timestamp,
                speed: 'standard',
                deduplicationKey: dedupKey,
                turnId: currentTurnId,
                toolSequence: pendingToolSequence.length > 0 ? pendingToolSequence : undefined,
                userMessage: pendingUserMessage,
                ...(pendingAssistantText ? { assistantText: pendingAssistantText } : {}),
                sessionId,
                ...(sessionCwd ? { projectPath: sessionCwd, workingDirectory: sessionCwd } : {}),
                ...(pendingLocAdded ? { locAdded: pendingLocAdded } : {}),
                ...(pendingLocRemoved ? { locRemoved: pendingLocRemoved } : {}),
                ...(pendingEditFailed ? { editFailed: pendingEditFailed } : {}),
              })

              pendingTools = []
              pendingToolSequence = []
              pendingUserMessage = ''
              pendingAssistantText = ''
              pendingOutputChars = 0
              pendingLocAdded = 0
              pendingLocRemoved = 0
              pendingEditFailed = 0
            }
          }

          yield* Stream.runForEach(
            readSessionLinesStream(source.path, undefined, {
              largeLineAsBuffer: true,
            }),
            rawLine =>
              Effect.try({
                try: () => {
                  sawAnyLine = true
                  processLine(rawLine)
                },
                catch: toError,
              }),
          )

          // Nothing read means unreadable, oversized or empty: caching that would pin an empty result.
          if (!sawAnyLine) return Stream.empty

          yield* writeCachedCodexResultsEffect(source.path, source.project, results, fp)

          return Stream.fromIterable(results)
        }),
      ),
    )

  return {
    parseStream,
  }
}

export function createCodexProvider(codexDir?: string, paths?: AppPaths): Provider<FileSystem.FileSystem | AppConfig> {
  // An Effect because the record is read when discovery runs, not when the module loads.
  const dir = Effect.map(resolveAppPaths(paths), resolved => resolveCodexHome(resolved.codexHome, codexDir))
  const discoverEffect = (): Effect.Effect<SessionSource[], Error, FileSystem.FileSystem | AppConfig> =>
    Effect.scoped(
      Effect.gen(function* () {
        return yield* discoverSessionsInDir(yield* dir)
      }),
    )

  return {
    name: 'codex',
    displayName: 'Codex',

    modelDisplayName(model: string): string {
      for (const [key, name] of modelDisplayEntries) {
        if (model === key || model.startsWith(key + '-')) return name
      }
      return model
    },

    toolDisplayName(rawTool: string): string {
      return toolNameMap[rawTool] ?? rawTool
    },

    probeRootsEffect(): Effect.Effect<ProbeRoot[], Error, AppConfig> {
      return Effect.map(dir, home => [
        { path: join(home, 'sessions'), label: 'sessions' },
        { path: join(home, 'archived_sessions'), label: 'archived' },
      ])
    },

    discoverSessionsEffect: discoverEffect,

    createSessionParser(
      source: SessionSource,
      seenKeys: Set<string>,
      _dateRange?: DateRange,
      context?: ProviderScanContext,
    ): SessionParser<FileSystem.FileSystem | AppConfig> {
      return createParser(source, seenKeys, context)
    },
  }
}

// Built without a pinned record: discovery reads the running `AppConfig.paths`.
export const codex = createCodexProvider()
