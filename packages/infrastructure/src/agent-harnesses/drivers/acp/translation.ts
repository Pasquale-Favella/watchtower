import {
  type ContentBlock,
  type PermissionOption,
  type RequestPermissionRequest,
  type RequestPermissionResponse,
  type SessionConfigOption,
  type SessionUpdate,
  type ToolCallContent,
  type ToolCallUpdate,
} from '@agentclientprotocol/sdk'
import type {
  AgentAccessMode,
  AgentCapabilities,
  AgentDriverEvent,
  AgentRequest,
  AgentRequestDecision,
  AgentToolMetadata,
} from '@watchtower/shared/schemas/execution'
import * as Schema from 'effect/Schema'

import { DIRECTOR_MCP_SERVER, DIRECTOR_TOOLS, hasDirectorEndpoint } from '../../director-instructions.js'
import { hasLedgerEndpoint, LEDGER_MCP_SERVER, LEDGER_TOOLS } from '../../ledger-instructions.js'
import {
  isOrchestratorToolTitle,
  isReadOnlyOrchestratorToolTitle,
  orchestrationAutoApproved,
  orchestrationReferenceFromRaw,
  ORCHESTRATOR_MCP_SERVER,
} from '../../orchestration.js'
import { type AcpSessionModelState, type AcpSessionModeState, promptCommands, sessionCapabilities } from './catalog.js'

const MAX_TOOL_TEXT = 64 * 1024

const MAX_TOOL_ITEMS = 64

const MAX_IMAGE_DATA = 512 * 1024

function boundedToolText(value: string): string {
  if (value.length <= MAX_TOOL_TEXT) return value
  const marker = '\n… [truncated]'
  return `${value.slice(0, MAX_TOOL_TEXT - marker.length)}${marker}`
}

function displayValue(value: unknown): string | undefined {
  if (value === undefined || value === null) return undefined
  if (typeof value === 'string') return boundedToolText(value)
  try {
    const encoded = JSON.stringify(value)
    return encoded === undefined ? undefined : boundedToolText(encoded)
  } catch {
    return '[unserializable native value]'
  }
}

const toolHintsSchema = Schema.Struct({
  command: Schema.optional(Schema.Union([Schema.String, Schema.Array(Schema.String)])),
  cmd: Schema.optional(Schema.String),
  cwd: Schema.optional(Schema.String),
  path: Schema.optional(Schema.String),
  filePath: Schema.optional(Schema.String),
  file_path: Schema.optional(Schema.String),
  paths: Schema.optional(Schema.Array(Schema.String)),
  url: Schema.optional(Schema.String),
  exitCode: Schema.optional(Schema.Number.check(Schema.isInt())),
  exit_code: Schema.optional(Schema.Number.check(Schema.isInt())),
  durationMs: Schema.optional(Schema.Number.check(Schema.isFinite(), Schema.isGreaterThanOrEqualTo(0))),
  duration_ms: Schema.optional(Schema.Number.check(Schema.isFinite(), Schema.isGreaterThanOrEqualTo(0))),
})
const decodeToolHints = Schema.decodeUnknownOption(toolHintsSchema)

const elicitationPropertySchema = Schema.Struct({
  type: Schema.optional(Schema.Literals(['string', 'number', 'integer', 'boolean', 'array'])),
  title: Schema.optional(Schema.String),
  description: Schema.optional(Schema.String),
  enum: Schema.optional(Schema.Array(Schema.Union([Schema.String, Schema.Number]))),
  format: Schema.optional(Schema.String),
  items: Schema.optional(Schema.Struct({ enum: Schema.optional(Schema.Array(Schema.String)) })),
})

export const elicitationFormSchema = Schema.Struct({
  properties: Schema.optional(Schema.Record(Schema.String, elicitationPropertySchema)),
  required: Schema.optional(Schema.Array(Schema.String)),
})

export const elicitationRequestSchema = Schema.Struct({
  mode: Schema.String,
  message: Schema.String,
  sessionId: Schema.optional(Schema.NullOr(Schema.String)),
  requestId: Schema.optional(Schema.String),
  toolCallId: Schema.optional(Schema.NullOr(Schema.String)),
  requestedSchema: Schema.optional(Schema.Unknown),
  _meta: Schema.optional(Schema.NullOr(Schema.Record(Schema.String, Schema.Unknown))),
})

const fieldlessFormSchema = Schema.Struct({ properties: Schema.optional(Schema.Record(Schema.String, Schema.Unknown)) })
const decodeFieldlessForm = Schema.decodeUnknownOption(fieldlessFormSchema)

/**
 * ACP reports an MCP tool by its title: the bare name, or the name with an agent-specific server prefix, optionally
 * followed by a parenthesised note.
 */
const LEDGER_TOOL_TITLE = new RegExp(
  `^(?:(?:mcp__)?watchtower[-_]ledger(?:__|_|\\s*[:/.]\\s*))?ledger_(?:${LEDGER_TOOLS.join('|')})(?:\\s*\\([^)]*\\))?$`,
)

/** Matched as a whole token, so a server named `watchtower-ledger-evil` does not match. */
const LEDGER_SERVER_TOKEN = new RegExp(`(?<![\\w-])${LEDGER_MCP_SERVER}(?![\\w-])`)

/**
 * Counts only while the ledger endpoint is attached; otherwise any server could claim a ledger tool name and skip
 * the approval.
 */
const isLedgerToolTitle = (
  title: string | null | undefined,
  endpoints: ReadonlyArray<{ readonly name: string }> | undefined,
): boolean => typeof title === 'string' && hasLedgerEndpoint(endpoints) && LEDGER_TOOL_TITLE.test(title.trim())

const DIRECTOR_TOOL_TITLE = new RegExp(
  `^(?:(?:mcp__)?watchtower[-_]director(?:__|_|\\s*[:/.]\\s*))?(?:${DIRECTOR_TOOLS.join('|')})(?:\\s*\\([^)]*\\))?$`,
)
const DIRECTOR_SERVER_TOKEN = new RegExp(`(?<![\\w-])${DIRECTOR_MCP_SERVER}(?![\\w-])`)

/** Counts only while the Director endpoint is attached, for the same reason as a ledger tool. */
const isDirectorToolTitle = (
  title: string | null | undefined,
  endpoints: ReadonlyArray<{ readonly name: string }> | undefined,
): boolean => typeof title === 'string' && hasDirectorEndpoint(endpoints) && DIRECTOR_TOOL_TITLE.test(title.trim())

/** Codex wrapped as an ACP agent asks before an MCP tool call with a field-less form tagged `mcp_tool_call`. */
export function mcpToolApproval(
  request: Schema.Schema.Type<typeof elicitationRequestSchema>,
  endpoints: ReadonlyArray<{ readonly name: string }> | undefined,
):
  | { readonly toolName: string; readonly orchestration: boolean; readonly ledger: boolean; readonly director: boolean }
  | undefined {
  if (request._meta?.['codex_approval_kind'] !== 'mcp_tool_call') return undefined
  const form = decodeFieldlessForm(request.requestedSchema)
  if (form._tag === 'None' || Object.keys(form.value.properties ?? {}).length > 0) return undefined
  const toolName = typeof request._meta['tool_name'] === 'string' ? request._meta['tool_name'] : ''
  return {
    toolName,
    orchestration: isOrchestratorToolTitle(toolName) && request.message.includes(ORCHESTRATOR_MCP_SERVER),
    ledger: isLedgerToolTitle(toolName, endpoints) && LEDGER_SERVER_TOKEN.test(request.message),
    director: isDirectorToolTitle(toolName, endpoints) && DIRECTOR_SERVER_TOKEN.test(request.message),
  }
}

export type CreateElicitationResponse =
  | { readonly action: 'accept'; readonly content?: Record<string, string | number | boolean | ReadonlyArray<string>> }
  | { readonly action: 'decline' }
  | { readonly action: 'cancel' }

function toolHints(value: unknown): Schema.Schema.Type<typeof toolHintsSchema> | undefined {
  const decoded = decodeToolHints(value)
  return decoded._tag === 'Some' ? decoded.value : undefined
}

function toolCategory(kind: ToolCallUpdate['kind']): AgentToolMetadata['category'] {
  switch (kind) {
    case 'execute':
      return 'command'
    case 'read':
      return 'fileRead'
    case 'edit':
    case 'delete':
    case 'move':
      return 'fileWrite'
    case 'search':
      return 'search'
    case 'fetch':
      return 'web'
    case null:
    case undefined:
      return undefined
    default:
      return 'other'
  }
}

function filePatch(path: string, oldText: string | null | undefined, newText: string, budget: number): string {
  const limit = Math.max(0, Math.floor((budget - 256 - path.length * 2) / 4))
  const before = (oldText ?? '').slice(0, limit)
  const after = newText.slice(0, limit)
  const lines = (value: string) => (value.length === 0 ? [] : value.replace(/\n$/, '').split('\n'))
  const removed = lines(before)
  const added = lines(after)
  const truncated = before.length < (oldText?.length ?? 0) || after.length < newText.length
  const headerPath = path.replace(/[\r\n]/g, ' ')
  return [
    `--- ${oldText == null ? '/dev/null' : `a/${headerPath}`}`,
    `+++ b/${headerPath}`,
    `@@ -${removed.length ? 1 : 0},${removed.length} +${added.length ? 1 : 0},${added.length} @@`,
    ...removed.map(line => `-${line}`),
    ...added.map(line => `+${line}`),
    ...(truncated ? ['[Diff display truncated]'] : []),
  ]
    .join('\n')
    .slice(0, budget)
}

/** Quotes what a plain join would make read as several arguments. */
const commandLine = (words: ReadonlyArray<unknown>) =>
  words.map(word => (/^[\w@%+=:,./-]+$/.test(String(word)) ? word : JSON.stringify(word))).join(' ')

export function toolMetadata(update: ToolCallUpdate, knownOrchestration = false): AgentToolMetadata {
  const input = toolHints(update.rawInput)
  const output = toolHints(update.rawOutput)
  const nativeCommand = input?.command ?? input?.cmd
  const command = typeof nativeCommand === 'string' ? nativeCommand : nativeCommand && commandLine(nativeCommand)
  // Classified by tool name, whatever the ACP tool kind reports.
  const delegation = knownOrchestration || isOrchestratorToolTitle(update.title)
  const category = delegation ? 'delegation' : toolCategory(update.kind)
  const orchestration = delegation ? orchestrationReferenceFromRaw(update.rawOutput) : undefined
  const exitCode = output?.exitCode ?? output?.exit_code
  const durationMs = output?.durationMs ?? output?.duration_ms
  const changes: NonNullable<AgentToolMetadata['changes']>[number][] = []
  let patchBudget = MAX_TOOL_TEXT
  for (const content of (update.content ?? []).slice(0, MAX_TOOL_ITEMS)) {
    if (content.type !== 'diff') continue
    const path = content.path.slice(0, 4096)
    const diff = patchBudget > 256 ? filePatch(path, content.oldText, content.newText, patchBudget) : undefined
    patchBudget -= diff?.length ?? 0
    const kind = update.kind === 'delete' ? 'delete' : content.oldText == null ? 'add' : 'update'
    changes.push({ path, kind, ...(diff !== undefined ? { diff } : {}) })
  }
  const paths = [
    ...new Set([
      ...(update.locations ?? []).slice(0, MAX_TOOL_ITEMS).map(location => location.path),
      ...(input?.paths ?? []).slice(0, MAX_TOOL_ITEMS),
      ...[input?.path ?? input?.filePath ?? input?.file_path].filter((path): path is string => path !== undefined),
      ...changes.map(change => change.path),
    ]),
  ]
    .slice(0, MAX_TOOL_ITEMS)
    .map(path => path.slice(0, 4096))
  return {
    ...(category ? { category } : {}),
    ...(orchestration ? { orchestration } : {}),
    ...(update.title ? { description: update.title.slice(0, 4096) } : {}),
    ...(command !== undefined ? { command: command.slice(0, MAX_TOOL_TEXT) } : {}),
    ...(input?.cwd !== undefined ? { cwd: input.cwd.slice(0, 4096) } : {}),
    ...(input?.url !== undefined ? { url: input.url.slice(0, 4096) } : {}),
    ...(exitCode !== undefined ? { exitCode } : {}),
    ...(durationMs !== undefined ? { durationMs } : {}),
    ...(paths.length ? { paths } : {}),
    ...(changes.length ? { changes } : {}),
  }
}

function contentText(content: ContentBlock): string | undefined {
  if (content.type === 'text') return content.text
  if (content.type === 'resource' && 'text' in content.resource) return content.resource.text
  if (content.type === 'resource_link') return `${content.title ?? content.name}\n${content.uri}`
  return undefined
}

const MAX_PROMPT_ARGUMENT = 2048

function argumentText(value: unknown): string {
  const text = displayValue(value) ?? ''
  return text.length > MAX_PROMPT_ARGUMENT ? `${text.slice(0, MAX_PROMPT_ARGUMENT)}… [truncated]` : text
}

/** Matches the name too: a path under an unknown name can grant or upload something. */
function isArgumentShown(name: string, value: unknown, tool: AgentToolMetadata, diffs: ReadonlySet<unknown>): boolean {
  if (value == null) return true
  const paths: ReadonlyArray<unknown> = tool.paths ?? []
  switch (name) {
    case 'command':
    case 'cmd':
      return tool.command === (Array.isArray(value) ? commandLine(value) : value)
    case 'cwd':
      return tool.cwd === value
    case 'url':
      return tool.url === value
    case 'path':
    case 'filePath':
    case 'file_path':
    case 'paths':
      return [value].flat().every(path => paths.includes(path))
    case 'content':
    case 'old_string':
    case 'new_string':
      return diffs.has(value)
    default:
      return false
  }
}

function permissionNote(item: ToolCallContent): string | undefined {
  if (item.type === 'diff') return undefined
  if (item.type === 'terminal') return '[terminal]'
  const { content } = item
  const uri = content.type === 'resource' ? content.resource.uri : undefined
  const about = content.type === 'resource_link' ? content.description : undefined
  return [contentText(content) ?? `[${content.type}]`, uri, about].filter(Boolean).join('\n')
}

/** Adds the warnings and arguments that the tool metadata leaves out, so nobody approves without them. */
export function permissionDetails(toolCall: ToolCallUpdate): Pick<AgentRequest, 'prompt' | 'tool'> {
  const { rawInput, locations } = toolCall
  const content = (toolCall.content ?? []).slice(0, MAX_TOOL_ITEMS)
  const tool = toolMetadata(toolCall)
  const diffs = new Set(content.flatMap(item => (item.type === 'diff' ? [item.oldText, item.newText] : [])))
  const hidden =
    typeof rawInput === 'object' && rawInput !== null && !Array.isArray(rawInput)
      ? Object.entries(rawInput)
          .filter(([name, value]) => !isArgumentShown(name, value, tool, diffs))
          .map(([name, value]) => `${name}: ${argumentText(value)}`)
      : [argumentText(rawInput)]
  const partial =
    (toolCall.content?.length ?? 0) > MAX_TOOL_ITEMS ||
    (locations?.length ?? 0) > MAX_TOOL_ITEMS ||
    content.some(
      item => item.type === 'terminal' || (item.type === 'content' && contentText(item.content) === undefined),
    )
  const title = toolCall.title ?? 'The agent requests permission to run a tool.'
  return {
    prompt: boundedToolText([title, ...content.map(permissionNote), ...hidden].filter(Boolean).join('\n')),
    tool: { ...tool, ...(partial ? { partial } : {}) },
  }
}

function imageEvent(
  content: Extract<ContentBlock, { type: 'image' }>,
  itemId?: string,
  alt?: string,
): AgentDriverEvent {
  if (!/^image\/(png|jpeg|gif|webp|avif)$/.test(content.mimeType) || content.data.length > MAX_IMAGE_DATA) {
    return { kind: 'nativeNotice', message: 'ACP image format or size is unsupported for inline display.' }
  }
  if (content.data.length > 0 && content.data.length % 4 !== 1 && /^[A-Za-z0-9+/]+={0,2}$/.test(content.data)) {
    return {
      kind: 'media',
      mediaType: content.mimeType,
      url: `data:${content.mimeType};base64,${content.data}`,
      ...(itemId ? { itemId } : {}),
      ...(alt ? { alt: alt.slice(0, 4096) } : {}),
    }
  }
  return { kind: 'nativeNotice', message: 'ACP image did not contain valid inline image data.' }
}

function toolContentText(update: ToolCallUpdate): string | undefined {
  const raw = displayValue(update.rawOutput)
  const parts: string[] = []
  let remaining = MAX_TOOL_TEXT
  let truncated = false
  for (const [index, item] of (update.content ?? []).entries()) {
    if (item.type !== 'content') continue
    const value = contentText(item.content)
    if (value === undefined) continue
    if (remaining <= 0 || index >= MAX_TOOL_ITEMS) {
      truncated = true
      continue
    }
    if (value.length > remaining) truncated = true
    parts.push(value.slice(0, remaining))
    remaining -= value.length + 1
  }
  let text = parts.join('\n')
  if (truncated) text = boundedToolText(`${text}\n… [truncated]`)
  if (raw !== undefined && text && raw !== text) return boundedToolText(`${raw}\n\n${text}`)
  return raw ?? (update.content != null ? text : undefined)
}

function translateTool(update: ToolCallUpdate, started: boolean, orchestration: boolean): readonly AgentDriverEvent[] {
  const metadata = toolMetadata(update, orchestration)
  const input = displayValue(update.rawInput)
  const output = toolContentText(update)
  const name = update.title?.trim().slice(0, 4096)
  const fields = {
    toolCallId: update.toolCallId,
    ...(name ? { name } : {}),
    ...(input !== undefined ? { input } : {}),
    ...metadata,
  }
  const events: AgentDriverEvent[] = []
  if (update.status === 'completed' || update.status === 'failed') {
    events.push({
      kind: 'toolCompleted',
      ...fields,
      ...(output !== undefined ? { output } : {}),
      ...(update.status === 'failed' ? { error: output || name || 'Tool failed' } : {}),
    })
  } else {
    if (started) events.push({ kind: 'toolStarted', ...fields, name: name || update.kind || 'tool' })
    if (!started || output !== undefined)
      events.push({ kind: 'toolUpdated', ...fields, ...(output !== undefined ? { output, append: false } : {}) })
  }
  for (const [index, content] of (update.content ?? []).slice(0, MAX_TOOL_ITEMS).entries()) {
    if (content.type === 'content' && content.content.type === 'image')
      events.push(imageEvent(content.content, `${update.toolCallId}:image:${index}`, name))
    else if (content.type === 'terminal')
      events.push({
        kind: 'nativeNotice',
        message: 'ACP referenced terminal output without an available client terminal.',
      })
  }
  return events
}

export interface AcpTranslationState {
  readonly orchestrationToolCalls: Set<string>
  eventSequence: number
  liveCapabilities: AgentCapabilities
  configOptions: ReadonlyArray<SessionConfigOption>
  modeState?: AcpSessionModeState | undefined
  modelState?: AcpSessionModelState | undefined
}

export function translateUpdate(update: SessionUpdate, state: AcpTranslationState): ReadonlyArray<AgentDriverEvent> {
  switch (update.sessionUpdate) {
    case 'agent_message_chunk':
    case 'agent_thought_chunk': {
      if (update.content.type === 'text') {
        return [
          update.sessionUpdate === 'agent_message_chunk'
            ? { kind: 'textDelta', text: update.content.text }
            : { kind: 'reasoningDelta', text: update.content.text },
        ]
      }
      if (update.content.type === 'image') return [imageEvent(update.content)]
      return [
        {
          kind: 'nativeNotice',
          message: `ACP emitted unsupported ${update.content.type} message content.`,
        },
      ]
    }
    case 'user_message_chunk':
      return []
    case 'tool_call': {
      if (isOrchestratorToolTitle(update.title)) state.orchestrationToolCalls.add(update.toolCallId)
      return translateTool(update, true, state.orchestrationToolCalls.has(update.toolCallId))
    }
    case 'tool_call_update': {
      const delegation = state.orchestrationToolCalls.has(update.toolCallId)
      if (update.status === 'completed' || update.status === 'failed')
        state.orchestrationToolCalls.delete(update.toolCallId)
      return translateTool(update, false, delegation)
    }
    case 'usage_update': {
      state.eventSequence += 1
      return [
        {
          kind: 'usageReported',
          semantics: 'cumulative',
          scope: 'session',
          revision: `acp-usage:${state.eventSequence}`,
          ...(update.cost ? { cost: update.cost.amount, currency: update.cost.currency } : {}),
        },
      ]
    }
    case 'plan':
      return [
        {
          kind: 'planUpdated',
          entries: update.entries.slice(0, 128).map(entry => ({
            content: entry.content.slice(0, 4096),
            status: entry.status === 'in_progress' ? 'inProgress' : entry.status,
          })),
        },
      ]
    case 'current_mode_update':
      if (state.modeState) state.modeState = { ...state.modeState, currentModeId: update.currentModeId }
      state.liveCapabilities = {
        ...state.liveCapabilities,
        ...sessionCapabilities({
          configOptions: state.configOptions,
          modes: state.modeState,
          models: state.modelState,
        }),
      }
      return [
        { kind: 'capabilitiesUpdated', capabilities: state.liveCapabilities },
        { kind: 'nativeNotice', message: `ACP mode changed to ${update.currentModeId}.` },
      ]
    case 'config_option_update':
      state.configOptions = update.configOptions
      state.liveCapabilities = {
        ...state.liveCapabilities,
        ...sessionCapabilities({
          configOptions: update.configOptions,
          modes: state.modeState,
          models: state.modelState,
        }),
      }
      return [{ kind: 'capabilitiesUpdated', capabilities: state.liveCapabilities }]
    case 'available_commands_update':
      state.liveCapabilities = {
        ...state.liveCapabilities,
        commands: promptCommands(update.availableCommands),
      }
      return [{ kind: 'capabilitiesUpdated', capabilities: state.liveCapabilities }]
    case 'session_info_update':
      return [
        {
          kind: 'sessionMetadataUpdated',
          ...(update.title !== undefined ? { title: update.title } : {}),
          ...(update.updatedAt !== undefined ? { updatedAt: update.updatedAt } : {}),
          ...(update._meta !== undefined ? { metadata: update._meta } : {}),
        },
      ]
  }
}

export function permissionOptions(options: ReadonlyArray<PermissionOption>) {
  return options.map(option => {
    const persistent = option.kind === 'allow_always' || option.kind === 'reject_always'
    let kind: 'allow' | 'deny' | 'allowAlways' | 'other' = 'other'
    let decision: AgentRequestDecision | undefined
    if (option.kind === 'allow_once' || option.kind === 'allow_always') {
      kind = option.kind === 'allow_always' ? 'allowAlways' : 'allow'
      decision = { kind: 'approve', optionId: option.optionId }
    } else if (option.kind === 'reject_once' || option.kind === 'reject_always') {
      kind = 'deny'
      decision = { kind: 'deny', optionId: option.optionId }
    }
    return {
      id: option.optionId,
      label: option.name,
      scope: persistent ? ('session' as const) : ('once' as const),
      kind,
      ...(decision ? { decision } : {}),
    }
  })
}

export function choosePermissionResponse(
  options: ReadonlyArray<PermissionOption>,
  decision: AgentRequestDecision,
): RequestPermissionResponse | undefined {
  if (decision.kind === 'cancel') return { outcome: { outcome: 'cancelled' } }
  if (decision.kind === 'deny') {
    const selected = decision.optionId
      ? options.find(option => option.optionId === decision.optionId)
      : options.find(option => option.kind === 'reject_once')
    if (!selected) return { outcome: { outcome: 'cancelled' } }
    if (selected.kind === 'reject_once' || selected.kind === 'reject_always')
      return { outcome: { outcome: 'selected', optionId: selected.optionId } }
    return undefined
  }
  if (decision.kind !== 'approve') return undefined
  const selected = decision.optionId
    ? options.find(option => option.optionId === decision.optionId)
    : options.find(option => option.kind === 'allow_once')
  if (!selected || (selected.kind !== 'allow_once' && selected.kind !== 'allow_always')) return undefined
  return { outcome: { outcome: 'selected', optionId: selected.optionId } }
}

export function questionFields(form: Schema.Schema.Type<typeof elicitationFormSchema>, message: string) {
  const properties = Object.entries(form.properties ?? {})
  if (properties.length === 0 || properties.length > 64) return undefined
  if (properties.some(([, property]) => property.type === 'array' && !property.items?.enum)) return undefined
  return properties.map(([id, property], index) => {
    const isMultiSelect = property.type === 'array'
    const values = isMultiSelect ? (property.items?.enum ?? []) : (property.enum ?? [])
    const booleanOptions = property.type === 'boolean' ? ['true', 'false'] : []
    const options = (values.length > 0 ? values.map(String) : booleanOptions).slice(0, 64).map(value => ({
      id: value,
      label: property.type === 'boolean' ? (value === 'true' ? 'Yes' : 'No') : value,
      ...(property.description ? { description: property.description } : {}),
    }))
    return {
      id,
      prompt: property.description ?? message,
      header: property.title ?? `Question ${index + 1}`,
      allowCustomAnswer: options.length === 0,
      isSecret: property.format === 'password',
      multiSelect: isMultiSelect,
      options,
    }
  })
}

export function elicitationResponse(
  decision: AgentRequestDecision,
  questions: NonNullable<ReturnType<typeof questionFields>>,
  form: Schema.Schema.Type<typeof elicitationFormSchema>,
): CreateElicitationResponse | undefined {
  if (decision.kind === 'cancel') return { action: 'cancel' }
  if (decision.kind === 'deny') return { action: 'decline' }
  if (decision.kind !== 'answers') return undefined
  const properties = form.properties ?? {}
  const required = new Set(form.required ?? [])
  if (Object.keys(decision.answers).some(key => !(key in properties))) return undefined
  if (Array.from(required).some(key => !(key in decision.answers))) return undefined
  const content: Record<string, string | number | boolean | ReadonlyArray<string>> = {}
  for (const question of questions) {
    const answer = decision.answers[question.id]
    if (answer === undefined) continue
    const property = properties[question.id]
    if (!property) return undefined
    if (property.type === 'array') {
      if (!Array.isArray(answer)) return undefined
      const choices = property.items?.enum
      if (choices && answer.some(value => !choices.includes(value))) return undefined
      content[question.id] = answer
      continue
    }
    if (typeof answer !== 'string') return undefined
    if (property.enum && !property.enum.some(value => String(value) === answer)) return undefined
    if (property.type === 'boolean') {
      if (answer !== 'true' && answer !== 'false') return undefined
      content[question.id] = answer === 'true'
    } else if (property.type === 'number' || property.type === 'integer') {
      const value = Number(answer)
      if (!Number.isFinite(value) || (property.type === 'integer' && !Number.isInteger(value))) return undefined
      content[question.id] = value
    } else {
      content[question.id] = answer
    }
  }
  return { action: 'accept', content }
}

const READ_TOOL_KINDS: ReadonlyArray<string> = ['read', 'search', 'think']

const EDIT_TOOL_KINDS: ReadonlyArray<string> = ['edit', 'delete', 'move']

/**
 * Picks only the one-time option: a persistent "always" choice is never made for the user, so without a one-time
 * option it asks.
 */
export function automaticPermission(
  accessMode: AgentAccessMode,
  params: Pick<RequestPermissionRequest, 'options' | 'toolCall'>,
  mcpEndpoints?: ReadonlyArray<{ readonly name: string }>,
): RequestPermissionResponse | undefined {
  const kind = params.toolCall.kind ?? 'other'
  const title = params.toolCall.title
  const allowed =
    READ_TOOL_KINDS.includes(kind) ||
    isReadOnlyOrchestratorToolTitle(title) ||
    isLedgerToolTitle(title, mcpEndpoints) ||
    isDirectorToolTitle(title, mcpEndpoints) ||
    (orchestrationAutoApproved(accessMode) && isOrchestratorToolTitle(title)) ||
    accessMode === 'full-access' ||
    ((accessMode === 'auto-accept-edits' || accessMode === 'auto') && EDIT_TOOL_KINDS.includes(kind))
  const once = allowed ? params.options.find(option => option.kind === 'allow_once') : undefined
  return once ? { outcome: { outcome: 'selected', optionId: once.optionId } } : undefined
}

export function consentResponse(decision: AgentRequestDecision): CreateElicitationResponse | undefined {
  if (decision.kind === 'approve' && (decision.optionId === undefined || decision.optionId === 'allow-once'))
    return { action: 'accept', content: {} }
  if (decision.kind === 'deny') return { action: 'decline' }
  if (decision.kind === 'cancel') return { action: 'cancel' }
  return undefined
}
