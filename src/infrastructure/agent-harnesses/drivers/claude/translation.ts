import type { PermissionResult, PermissionUpdate, SDKMessage } from '@anthropic-ai/claude-agent-sdk'
import * as Schema from 'effect/Schema'

import type { AgentSessionContext } from '@/core/ports/agent-driver.js'
import { isClaudeOrchestratorTool, orchestrationReference } from '@/infrastructure/agent-harnesses/orchestration.js'
import type {
  AgentDriverEvent,
  AgentRequest,
  AgentRequestDecision,
  AgentToolMetadata,
} from '@/shared/schemas/execution.js'
import type { AgentRunId } from '@/shared/schemas/workspace.js'

/**
 * Protocol translation for the Claude Agent SDK driver: pure mappings from SDK messages, tool calls and permission
 * prompts to driver events, request cards and tool metadata. `translateClaudeMessage` folds one SDK message into the
 * translation state and returns what the driver must do; the SDK query, its input queue, run channels and pending
 * requests stay in driver.ts.
 */

const MAX_TOOL_TEXT_BYTES = 8192
/** Tool input and output text is bounded to this many bytes before it is chunked into events. */
export const MAX_TOOL_CONTENT_BYTES = 128 * 1024
const TOOL_TEXT_CHUNK_SIZE = 1000

export const askUserQuestionSchema = Schema.Struct({
  questions: Schema.Array(
    Schema.Struct({
      question: Schema.String,
      header: Schema.optional(Schema.String),
      options: Schema.Array(Schema.Struct({ label: Schema.String, description: Schema.optional(Schema.String) })).pipe(
        Schema.check(Schema.isMinLength(2), Schema.isMaxLength(4)),
      ),
      multiSelect: Schema.Boolean,
    }),
  ).pipe(Schema.check(Schema.isMinLength(1), Schema.isMaxLength(4))),
})

export type ParsedAskUserQuestion = Schema.Schema.Type<typeof askUserQuestionSchema>

export const boundedText = (text: string, byteLimit = MAX_TOOL_TEXT_BYTES): string => {
  const encoder = new TextEncoder()
  if (encoder.encode(text).byteLength <= byteLimit) return text
  let end = Math.min(text.length, byteLimit)
  while (encoder.encode(text.slice(0, end)).byteLength > byteLimit - 32) end -= Math.max(1, Math.floor(end / 8))
  return `${text.slice(0, end)}… [truncated]`
}

function boundedEventField(text: string, byteLimit: number): string {
  let bounded = boundedText(text, byteLimit)
  while (new TextEncoder().encode(JSON.stringify(bounded)).byteLength > byteLimit)
    bounded = `${bounded.slice(0, Math.floor(bounded.length * 0.8))}… [truncated]`
  return bounded
}

export const encodeToolInput = (input: unknown, byteLimit = MAX_TOOL_TEXT_BYTES): string | undefined => {
  try {
    const encoded = JSON.stringify(input)
    return encoded === undefined ? undefined : boundedText(encoded, byteLimit)
  } catch {
    return undefined
  }
}

const toolInputDetailsSchema = Schema.Struct({
  command: Schema.optional(Schema.String),
  cwd: Schema.optional(Schema.String),
  description: Schema.optional(Schema.String),
  model: Schema.optional(Schema.NullOr(Schema.String)),
  subagent_type: Schema.optional(Schema.NullOr(Schema.String)),
  file_path: Schema.optional(Schema.String),
  path: Schema.optional(Schema.String),
  pattern: Schema.optional(Schema.String),
  query: Schema.optional(Schema.String),
  url: Schema.optional(Schema.String),
})
const decodeUnknownOptionToolInputDetails = Schema.decodeUnknownOption(toolInputDetailsSchema)

const toolOutputDetailsSchema = Schema.Struct({
  stdout: Schema.optional(Schema.String),
  stderr: Schema.optional(Schema.String),
  exitCode: Schema.optional(Schema.Number.check(Schema.isInt())),
  exit_code: Schema.optional(Schema.Number.check(Schema.isInt())),
  durationMs: Schema.optional(Schema.Number.check(Schema.isFinite(), Schema.isGreaterThanOrEqualTo(0))),
  duration_ms: Schema.optional(Schema.Number.check(Schema.isFinite(), Schema.isGreaterThanOrEqualTo(0))),
  filePath: Schema.optional(Schema.String),
  type: Schema.optional(Schema.String),
  staged: Schema.optional(Schema.Boolean),
  structuredPatch: Schema.optional(
    Schema.Array(
      Schema.Struct({
        oldStart: Schema.Number.check(Schema.isInt()),
        oldLines: Schema.Number.check(Schema.isInt()),
        newStart: Schema.Number.check(Schema.isInt()),
        newLines: Schema.Number.check(Schema.isInt()),
        lines: Schema.Array(Schema.String),
      }),
    ),
  ),
  gitDiff: Schema.optional(Schema.Struct({ filename: Schema.String, status: Schema.String, patch: Schema.String })),
})
const decodeUnknownOptionToolOutputDetails = Schema.decodeUnknownOption(toolOutputDetailsSchema)

export function toolOutputDetails(value: unknown): { readonly metadata: AgentToolMetadata; readonly output?: string } {
  const decoded = decodeUnknownOptionToolOutputDetails(value)
  if (decoded._tag !== 'Some') return { metadata: {} }
  const result = decoded.value
  const metadata: AgentToolMetadata = {
    ...(result.exitCode !== undefined || result.exit_code !== undefined
      ? { exitCode: result.exitCode ?? result.exit_code }
      : {}),
    ...(result.durationMs !== undefined || result.duration_ms !== undefined
      ? { durationMs: result.durationMs ?? result.duration_ms }
      : {}),
  }
  const path = result.filePath ?? result.gitDiff?.filename
  if (path && !result.staged) {
    let patch = result.gitDiff?.patch
    if (patch === undefined && result.structuredPatch?.length)
      patch = result.structuredPatch
        .map(
          part =>
            `@@ -${part.oldStart},${part.oldLines} +${part.newStart},${part.newLines} @@\n${part.lines.join('\n')}`,
        )
        .join('\n')
    if (patch !== undefined) {
      const displayPath = boundedEventField(path, 1024)
      const changes: NonNullable<AgentToolMetadata['changes']> = [
        {
          path: displayPath,
          kind: result.type === 'create' || result.gitDiff?.status === 'added' ? 'add' : 'update',
          diff: boundedEventField(patch, 6000),
        },
      ]
      return { metadata: { ...metadata, changes, paths: [displayPath] } }
    }
  }
  const output = [result.stdout, result.stderr]
    .filter((part): part is string => part !== undefined && part.length > 0)
    .join('\n')
  return { metadata, ...(result.stdout !== undefined || result.stderr !== undefined ? { output } : {}) }
}

export function toolMetadata(name: string, input: unknown): AgentToolMetadata {
  const decoded = decodeUnknownOptionToolInputDetails(input)
  const details = decoded._tag === 'Some' ? decoded.value : undefined
  const categories: Readonly<Record<string, AgentToolMetadata['category']>> = {
    Bash: 'command',
    Read: 'fileRead',
    Edit: 'fileWrite',
    MultiEdit: 'fileWrite',
    Write: 'fileWrite',
    Glob: 'search',
    Grep: 'search',
    WebSearch: 'web',
    WebFetch: 'web',
    Task: 'subagent',
    Agent: 'subagent',
  }
  let result: AgentToolMetadata = {
    category: isClaudeOrchestratorTool(name)
      ? 'delegation'
      : name.startsWith('mcp__')
        ? 'mcp'
        : (categories[name] ?? 'other'),
  }
  function add(fields: AgentToolMetadata): void {
    const next = { ...result, ...fields }
    if (new TextEncoder().encode(JSON.stringify(next)).byteLength <= 6000) result = next
  }
  if (details?.command) add({ command: boundedText(details.command, 2048) })
  if (details?.cwd) add({ cwd: boundedText(details.cwd, 1024) })
  const path = details?.file_path ?? details?.path
  if (path) add({ paths: [boundedText(path, 1024)] })
  if (details?.url) add({ url: boundedText(details.url, 2048) })
  const description = details?.description ?? details?.subagent_type ?? details?.pattern ?? details?.query
  if (description) add({ description: boundedText(description, 2048) })
  if (result.category === 'subagent')
    add({
      delegate: {
        action: name,
        ...(details?.model ? { model: boundedText(details.model, 128) } : {}),
        children: [],
      },
    })
  return result
}

export const questionRequest = (
  input: ParsedAskUserQuestion,
  requestId: string,
  runId: AgentRunId,
  sessionId: AgentSessionContext['sessionId'],
  generation: number,
  nativeRequestId: string,
  toolCallId: string,
  toolInput: unknown,
): AgentRequest => {
  const questions = input.questions.map((question, questionIndex) => ({
    id: `q${questionIndex}`,
    prompt: question.question,
    ...(question.header ? { header: question.header } : {}),
    allowCustomAnswer: true,
    multiSelect: question.multiSelect,
    options: question.options.map((option, optionIndex) => ({
      id: `q${questionIndex}-o${optionIndex}`,
      label: option.label,
      ...(option.description ? { description: option.description } : {}),
    })),
  }))
  return {
    requestId,
    runId,
    sessionId,
    generation,
    kind: 'question',
    cancelDecision: { kind: 'cancel' },
    prompt: questions.map(({ prompt }) => prompt).join('\n'),
    questions,
    toolCallId,
    tool: toolMetadata('AskUserQuestion', toolInput),
    nativeRequestId,
  }
}

/**
 * Approval choices as the Claude Code client presents them: Approve and Decline primary, the session-wide
 * grant and Cancel behind the extra-options menu. Claude withholds a standing grant for some requests
 * (`suppressAlwaysAllowRule`), and then the only choices are Approve and Decline.
 */
export const makeAskRequest = (
  toolName: string,
  prompt: string,
  requestId: string,
  runId: AgentRunId,
  sessionId: AgentSessionContext['sessionId'],
  generation: number,
  nativeRequestId: string,
  toolCallId: string,
  toolInput: unknown,
  allowSession: boolean,
): AgentRequest => ({
  requestId,
  runId,
  sessionId,
  generation,
  kind: 'approval',
  prompt,
  toolCallId,
  tool: toolMetadata(toolName, toolInput),
  options: [
    {
      id: 'allow-once',
      label: 'Approve',
      scope: 'once',
      kind: 'allow',
      decision: { kind: 'approve', optionId: 'allow-once' },
    },
    ...(allowSession
      ? [
          {
            id: 'allow-session',
            label: 'Always allow this session',
            scope: 'session' as const,
            kind: 'allowAlways' as const,
            decision: { kind: 'approve' as const, optionId: 'allow-session' },
          },
        ]
      : []),
    { id: 'deny-once', label: 'Decline', scope: 'once', kind: 'deny', decision: { kind: 'deny' } },
    { id: 'cancel', label: 'Cancel', scope: 'once', kind: 'other', decision: { kind: 'cancel' } },
  ],
  questions: [],
  nativeRequestId,
})

const todoInputSchema = Schema.Struct({
  todos: Schema.Array(
    Schema.Struct({
      content: Schema.String,
      status: Schema.Literals(['pending', 'in_progress', 'completed']),
    }),
  ),
})
const decodeUnknownOptionTodoInput = Schema.decodeUnknownOption(todoInputSchema)

interface DelegateChild {
  readonly id: string
  readonly status: string
  readonly message?: string
}

interface StreamedTool {
  readonly id: string
  readonly bytes: number
  readonly truncated: boolean
}

/** What the translator remembers between SDK messages. Replaced, never mutated, by `translateClaudeMessage`. */
export interface ClaudeTranslationState {
  /** The run the SDK is working on: set when the SDK pulls or echoes its prompt, cleared when its turn ends. */
  readonly currentRunId: AgentRunId | undefined
  /** Runs that already reported `turnStarted`. */
  readonly startedRunIds: ReadonlySet<AgentRunId>
  /** Open tool calls and the run that owns each. */
  readonly activeTools: ReadonlyMap<string, AgentRunId>
  /** Open tool calls to the orchestration endpoint, whose result carries a delegation reference. */
  readonly orchestrationToolIds: ReadonlySet<string>
  /** Subagents started under each tool call. */
  readonly delegateChildrenByTool: ReadonlyMap<string, ReadonlyMap<string, DelegateChild>>
  /** Running subagent tasks, by SDK task id. */
  readonly delegateTasks: ReadonlyMap<string, { readonly runId: AgentRunId; readonly toolCallId: string }>
  /** Tool calls whose input is streaming, by content block index. */
  readonly streamedTools: ReadonlyMap<number, StreamedTool>
  /** The streamed assistant message, so deltas get a stable item id. */
  readonly streamMessageId: string | undefined
}

export const initialClaudeTranslationState: ClaudeTranslationState = {
  currentRunId: undefined,
  startedRunIds: new Set(),
  activeTools: new Map(),
  orchestrationToolIds: new Set(),
  delegateChildrenByTool: new Map(),
  delegateTasks: new Map(),
  streamedTools: new Map(),
  streamMessageId: undefined,
}

/** Session facts the translator reads; it never changes them. */
export interface ClaudeMessageContext {
  readonly nativeSessionId: string
  /** The session passed its own API key, so the SDK must report that key as its credential. */
  readonly usesOwnApiKey: boolean
  /** The run whose streamed prompt has this uuid, while the driver waits for the SDK to echo it. */
  readonly runForUserMessage: (uuid: string) => AgentRunId | undefined
}

/** What the driver does for one SDK message, in order. */
export type ClaudeMessageOutput =
  /** Offer the event to the run's channel; no run means the event has no owner and is dropped. */
  | { readonly _tag: 'Emit'; readonly runId: AgentRunId | undefined; readonly event: AgentDriverEvent }
  /** The SDK echoed the run's prompt: confirm acceptance and forget the uuid. */
  | { readonly _tag: 'Accepted'; readonly runId: AgentRunId; readonly userMessageUuid: string }
  /** The run's turn ended (its terminal event was emitted): settle acceptance, requests and the channel. */
  | { readonly _tag: 'TurnEnded'; readonly runId: AgentRunId }

/** A message that ends the session: another native session's message, or a credential the session did not pass. */
export type ClaudeMessageFailure = 'session-mismatch' | 'authentication-required'

export interface ClaudeMessageTranslation {
  readonly state: ClaudeTranslationState
  readonly outputs: ReadonlyArray<ClaudeMessageOutput>
  readonly failure?: ClaudeMessageFailure
}

const sdkMessageSessionId = (message: SDKMessage): string | undefined =>
  'session_id' in message && typeof message.session_id === 'string' ? message.session_id : undefined

const isOurApiKeyAuth = (message: SDKMessage): boolean =>
  message.type === 'system' && message.subtype === 'init' && message.apiKeySource === 'ANTHROPIC_API_KEY'

/** Tool text bounded and split into `toolUpdated` chunks. */
function toolTextEvents(
  toolCallId: string,
  field: 'input' | 'output',
  text: string,
  append = false,
): AgentDriverEvent[] {
  const content = boundedText(text, MAX_TOOL_CONTENT_BYTES)
  const events: AgentDriverEvent[] = []
  for (let offset = 0; offset < Math.max(1, content.length); offset += TOOL_TEXT_CHUNK_SIZE) {
    const chunk = content.slice(offset, offset + TOOL_TEXT_CHUNK_SIZE)
    events.push({
      kind: 'toolUpdated',
      toolCallId,
      ...(field === 'input' ? { input: chunk } : { output: chunk }),
      append: append || offset > 0,
    })
  }
  return events
}

/** The full tool input as chunks, and the plan when the tool is TodoWrite. */
function toolInputEvents(toolCallId: string, name: string, input: unknown): AgentDriverEvent[] {
  const events: AgentDriverEvent[] = []
  const encoded = encodeToolInput(input, MAX_TOOL_CONTENT_BYTES)
  if (encoded !== undefined) events.push(...toolTextEvents(toolCallId, 'input', encoded))
  if (name !== 'TodoWrite') return events
  const decoded = decodeUnknownOptionTodoInput(input)
  if (decoded._tag !== 'Some') return events
  const entries: Extract<AgentDriverEvent, { kind: 'planUpdated' }>['entries'][number][] = []
  for (const entry of decoded.value.todos) {
    const next = {
      content: boundedText(entry.content, 2048),
      status: entry.status === 'in_progress' ? ('inProgress' as const) : entry.status,
    }
    if (new TextEncoder().encode(JSON.stringify([...entries, next])).byteLength > 8000) break
    entries.push(next)
  }
  events.push({ kind: 'planUpdated', entries })
  if (entries.length < decoded.value.todos.length)
    events.push({
      kind: 'nativeNotice',
      message: 'The plan display was truncated because it exceeded the display limit.',
    })
  return events
}

/** Working copy of the state for one message; the caller sees only the finished value. */
interface Draft {
  currentRunId: AgentRunId | undefined
  startedRunIds: Set<AgentRunId>
  activeTools: Map<string, AgentRunId>
  orchestrationToolIds: Set<string>
  delegateChildrenByTool: Map<string, Map<string, DelegateChild>>
  delegateTasks: Map<string, { readonly runId: AgentRunId; readonly toolCallId: string }>
  streamedTools: Map<number, StreamedTool>
  streamMessageId: string | undefined
}

const draftOf = (state: ClaudeTranslationState): Draft => ({
  currentRunId: state.currentRunId,
  startedRunIds: new Set(state.startedRunIds),
  activeTools: new Map(state.activeTools),
  orchestrationToolIds: new Set(state.orchestrationToolIds),
  delegateChildrenByTool: new Map(
    [...state.delegateChildrenByTool].map(([toolCallId, children]) => [toolCallId, new Map(children)]),
  ),
  delegateTasks: new Map(state.delegateTasks),
  streamedTools: new Map(state.streamedTools),
  streamMessageId: state.streamMessageId,
})

/**
 * Folds one SDK message into the translation state. Returns the next state and the driver's work in order, or a
 * failure that ends the session (then no output applies).
 */
export function translateClaudeMessage(
  state: ClaudeTranslationState,
  message: SDKMessage,
  context: ClaudeMessageContext,
): ClaudeMessageTranslation {
  if (message.type === 'system' && message.subtype === 'init') {
    if (message.session_id !== context.nativeSessionId) return { state, outputs: [], failure: 'session-mismatch' }
    if (context.usesOwnApiKey && !isOurApiKeyAuth(message))
      return { state, outputs: [], failure: 'authentication-required' }
    return { state, outputs: [] }
  }
  const sessionIdFromMessage = sdkMessageSessionId(message)
  if (sessionIdFromMessage && sessionIdFromMessage !== context.nativeSessionId)
    return { state, outputs: [], failure: 'session-mismatch' }
  if (message.type === 'assistant' && message.parent_tool_use_id === null && message.error === 'authentication_failed')
    return { state, outputs: [], failure: 'authentication-required' }

  const draft = draftOf(state)
  const outputs: ClaudeMessageOutput[] = []
  const emit = (runId: AgentRunId | undefined, ...events: AgentDriverEvent[]) => {
    for (const event of events) outputs.push({ _tag: 'Emit', runId, event })
  }
  const markStarted = (runId: AgentRunId | undefined) => {
    if (!runId || draft.startedRunIds.has(runId)) return
    draft.startedRunIds.add(runId)
    emit(runId, { kind: 'turnStarted' })
  }
  const startTool = (
    runId: AgentRunId | undefined,
    toolCallId: string,
    name: string,
    input: unknown,
    streaming: boolean,
  ) => {
    if (!runId) return
    draft.activeTools.set(toolCallId, runId)
    if (isClaudeOrchestratorTool(name)) draft.orchestrationToolIds.add(toolCallId)
    const encoded = encodeToolInput(input, MAX_TOOL_CONTENT_BYTES)
    const initialInput = streaming && encoded === '{}' ? '' : encoded
    const inline = initialInput === undefined || JSON.stringify(initialInput).length <= 6000
    emit(runId, {
      kind: 'toolStarted',
      toolCallId,
      name,
      ...toolMetadata(name, input),
      input: inline ? initialInput : '',
    })
    if (!inline || name === 'TodoWrite') emit(runId, ...toolInputEvents(toolCallId, name, input))
  }
  const finish = (): ClaudeMessageTranslation => ({ state: draft, outputs })

  if (message.type === 'system' && message.subtype === 'task_started') {
    if (message.ambient || message.skip_transcript || (message.task_type !== 'local_agent' && !message.subagent_type))
      return finish()
    const runId = message.tool_use_id ? draft.activeTools.get(message.tool_use_id) : draft.currentRunId
    if (!runId) return finish()
    const toolCallId = message.tool_use_id ?? `delegate:${message.task_id}`
    const children = draft.delegateChildrenByTool.get(toolCallId) ?? new Map<string, DelegateChild>()
    draft.delegateChildrenByTool.set(toolCallId, children)
    children.set(message.task_id, {
      id: message.task_id,
      status: 'running',
      message: boundedText(message.description, 1024),
    })
    draft.delegateTasks.set(message.task_id, { runId, toolCallId })
    emit(runId, {
      kind: 'toolUpdated',
      toolCallId,
      name: 'Delegated agent',
      category: 'subagent',
      delegate: { action: 'Agent', children: [...children.values()] },
    })
    return finish()
  }
  if (message.type === 'system' && (message.subtype === 'task_progress' || message.subtype === 'task_notification')) {
    const task = draft.delegateTasks.get(message.task_id)
    if (!task) return finish()
    const children = draft.delegateChildrenByTool.get(task.toolCallId) ?? new Map<string, DelegateChild>()
    draft.delegateChildrenByTool.set(task.toolCallId, children)
    const status = message.subtype === 'task_progress' ? 'running' : message.status
    const detail = message.subtype === 'task_progress' ? (message.summary ?? message.description) : message.summary
    children.set(message.task_id, {
      id: message.task_id,
      status,
      ...(detail ? { message: boundedText(detail, 1024) } : {}),
    })
    emit(task.runId, {
      kind: 'toolUpdated',
      toolCallId: task.toolCallId,
      name: 'Delegated agent',
      category: 'subagent',
      delegate: { action: 'Agent', children: [...children.values()] },
    })
    if (message.subtype === 'task_notification') draft.delegateTasks.delete(message.task_id)
    return finish()
  }

  const echoedUuid =
    'user_message_uuid' in message && typeof message.user_message_uuid === 'string'
      ? message.user_message_uuid
      : undefined
  if (echoedUuid) {
    const acceptedRunId = context.runForUserMessage(echoedUuid)
    if (acceptedRunId) {
      outputs.push({ _tag: 'Accepted', runId: acceptedRunId, userMessageUuid: echoedUuid })
      draft.currentRunId = acceptedRunId
    }
  }

  if (message.type === 'stream_event') {
    if (message.parent_tool_use_id !== null) return finish()
    const event = message.event
    const runId = draft.currentRunId
    markStarted(runId)
    if (event.type === 'message_start') {
      draft.streamMessageId = event.message.id
      draft.streamedTools.clear()
    }
    if (event.type === 'content_block_start' && event.content_block.type === 'tool_use' && runId) {
      startTool(runId, event.content_block.id, event.content_block.name, event.content_block.input, true)
      draft.streamedTools.set(event.index, { id: event.content_block.id, bytes: 0, truncated: false })
    } else if (event.type === 'content_block_delta' && event.delta.type === 'input_json_delta') {
      const tool = draft.streamedTools.get(event.index)
      if (tool && !tool.truncated) {
        const partial = event.delta.partial_json
        const remaining = MAX_TOOL_CONTENT_BYTES - tool.bytes - 32
        let next = partial
        let truncated = false
        if (new TextEncoder().encode(partial).byteLength > remaining) {
          next = remaining >= 64 ? boundedText(partial, remaining) : '… [truncated]'
          truncated = true
        }
        draft.streamedTools.set(event.index, {
          id: tool.id,
          bytes: tool.bytes + new TextEncoder().encode(next).byteLength,
          truncated,
        })
        emit(runId, ...toolTextEvents(tool.id, 'input', next, true))
      }
    } else if (
      event.type === 'content_block_delta' &&
      event.delta.type === 'text_delta' &&
      event.delta.text.length > 0
    ) {
      emit(runId, {
        kind: 'textDelta',
        text: event.delta.text,
        itemId: `${draft.streamMessageId ?? runId}:${event.index}`,
      })
    } else if (
      event.type === 'content_block_delta' &&
      event.delta.type === 'thinking_delta' &&
      event.delta.thinking.length > 0
    ) {
      emit(runId, {
        kind: 'reasoningDelta',
        text: event.delta.thinking,
        itemId: `${draft.streamMessageId ?? runId}:${event.index}`,
      })
    }
    if (event.type === 'content_block_stop') draft.streamedTools.delete(event.index)
    return finish()
  }

  if (message.type === 'user') {
    const content = Array.isArray(message.message.content) ? message.message.content : []
    const structured = toolOutputDetails(
      content.filter(block => block.type === 'tool_result').length === 1 ? message.tool_use_result : undefined,
    )
    for (const block of content) {
      if (block.type !== 'tool_result') continue
      const runId = draft.activeTools.get(block.tool_use_id) ?? draft.currentRunId
      const output =
        structured.output ??
        (typeof block.content === 'string'
          ? block.content
          : Array.isArray(block.content)
            ? block.content.flatMap(part => (part.type === 'text' ? [part.text] : [])).join('\n')
            : undefined)
      if (output !== undefined) emit(runId, ...toolTextEvents(block.tool_use_id, 'output', output))
      const orchestration = draft.orchestrationToolIds.has(block.tool_use_id)
        ? orchestrationReference(output)
        : undefined
      draft.orchestrationToolIds.delete(block.tool_use_id)
      emit(runId, {
        kind: 'toolCompleted',
        toolCallId: block.tool_use_id,
        ...structured.metadata,
        ...(orchestration ? { orchestration } : {}),
        error:
          block.is_error || (structured.metadata.exitCode !== undefined && structured.metadata.exitCode !== 0)
            ? 'Tool execution failed.'
            : undefined,
      })
      draft.activeTools.delete(block.tool_use_id)
    }
    return finish()
  }

  if (message.type === 'tool_progress') {
    if (message.parent_tool_use_id !== null) return finish()
    emit(draft.activeTools.get(message.tool_use_id) ?? draft.currentRunId, {
      kind: 'toolUpdated',
      toolCallId: message.tool_use_id,
      durationMs: Math.max(0, message.elapsed_time_seconds * 1000),
    })
    return finish()
  }

  if (message.type === 'tool_use_summary') {
    for (const toolCallId of message.preceding_tool_use_ids) {
      emit(draft.activeTools.get(toolCallId) ?? draft.currentRunId, {
        kind: 'toolUpdated',
        toolCallId,
        description: boundedText(message.summary, 2048),
      })
    }
    return finish()
  }

  if (message.type === 'assistant') {
    if (message.parent_tool_use_id !== null) return finish()
    const runId = draft.currentRunId
    markStarted(runId)
    for (const block of message.message.content) {
      if (block.type !== 'tool_use') continue
      if (draft.activeTools.has(block.id)) {
        emit(runId, {
          kind: 'toolUpdated',
          toolCallId: block.id,
          name: block.name,
          ...toolMetadata(block.name, block.input),
        })
        emit(runId, ...toolInputEvents(block.id, block.name, block.input))
      } else {
        startTool(runId, block.id, block.name, block.input, false)
      }
    }
    return finish()
  }

  if (message.type === 'result') {
    const runId = draft.currentRunId
    if (!runId) return finish()
    draft.streamedTools.clear()
    draft.delegateTasks.clear()
    draft.delegateChildrenByTool.clear()
    draft.streamMessageId = undefined
    emit(runId, {
      kind: 'usageReported',
      semantics: 'final',
      scope: 'run',
      inputTokens: message.usage.input_tokens,
      outputTokens: message.usage.output_tokens,
    })
    if (message.stop_reason === 'interrupt') emit(runId, { kind: 'turnInterrupted' })
    else if (message.subtype === 'success' && !message.is_error) emit(runId, { kind: 'turnCompleted' })
    else emit(runId, { kind: 'turnFailed', message: 'Claude Agent SDK turn failed.' })
    for (const [toolCallId, toolRunId] of draft.activeTools)
      if (toolRunId === runId) draft.activeTools.delete(toolCallId)
    draft.startedRunIds.delete(runId)
    draft.currentRunId = undefined
    outputs.push({ _tag: 'TurnEnded', runId })
    return finish()
  }

  return finish()
}

/** The held `canUseTool` call a decision answers. */
export interface ClaudeToolRequest {
  readonly toolName: string
  readonly toolInput: Record<string, unknown>
  readonly toolUseID: string
  readonly suggestions?: ReadonlyArray<PermissionUpdate>
  /** Set when the tool is AskUserQuestion and its input decoded. */
  readonly questions?: ParsedAskUserQuestion
}

/** The answer when the request could not reach the user or the run ended under it. Never an approval. */
export const undeliveredPermissionResult: PermissionResult = {
  behavior: 'deny',
  message: 'The request could not be delivered to the user. Do not retry without explicit approval.',
  interrupt: true,
}

/** The native `canUseTool` answer for the user's decision. Anything that does not fit the request is a denial. */
export function permissionResultFor(request: ClaudeToolRequest, decision: AgentRequestDecision): PermissionResult {
  const { toolName, toolInput, toolUseID } = request
  if (decision.kind === 'approve') {
    if (decision.optionId === 'allow-session') {
      const updates: PermissionUpdate[] = request.suggestions?.length
        ? request.suggestions.map(suggestion => ({ ...suggestion, destination: 'session' as const }))
        : [{ type: 'addRules', rules: [{ toolName }], behavior: 'allow', destination: 'session' as const }]
      return {
        behavior: 'allow',
        updatedInput: toolInput,
        toolUseID,
        decisionClassification: 'user_permanent',
        updatedPermissions: updates,
      }
    }
    if (decision.optionId !== undefined && decision.optionId !== 'allow-once')
      return { behavior: 'deny', message: 'The selected approval option does not grant this action.' }
    return { behavior: 'allow', updatedInput: toolInput, toolUseID, decisionClassification: 'user_temporary' }
  }
  if (decision.kind === 'answers' && toolName === 'AskUserQuestion') {
    const parsedQuestions = request.questions
    if (!parsedQuestions) return { behavior: 'deny', message: 'No valid question request is pending.' }
    const nativeAnswers: Record<string, string | string[]> = {}
    let valid = true
    const answerIds = Object.keys(decision.answers)
    if (
      answerIds.length !== parsedQuestions.questions.length ||
      answerIds.some(key => !parsedQuestions.questions.some((_, index) => key === `q${index}`))
    )
      return { behavior: 'deny', message: 'The supplied answers do not match the pending questions.' }
    for (const [questionIndex, question] of parsedQuestions.questions.entries()) {
      const answer = decision.answers[`q${questionIndex}`]
      if (answer === undefined) {
        valid = false
        continue
      }
      const selections = Array.isArray(answer) ? answer : [answer]
      if (question.multiSelect !== Array.isArray(answer) || selections.length === 0) valid = false
      const labels = selections.flatMap(selection => {
        const prefix = `q${questionIndex}-o`
        if (!selection.startsWith(prefix)) return selection.trim() ? [selection] : []
        const option = question.options[Number(selection.slice(prefix.length))]
        return option ? [option.label] : []
      })
      if (labels.length !== selections.length) valid = false
      nativeAnswers[question.question] = Array.isArray(answer) ? labels : (labels[0] ?? '')
    }
    if (!valid || Object.keys(nativeAnswers).length === 0)
      return { behavior: 'deny', message: 'The supplied answers do not cover the pending questions.' }
    return { behavior: 'allow', updatedInput: { questions: toolInput.questions, answers: nativeAnswers } }
  }
  return {
    behavior: 'deny',
    message:
      decision.kind === 'deny'
        ? (decision.reason ?? 'The user denied this action.')
        : 'The user cancelled this request.',
    interrupt: decision.kind === 'cancel',
  }
}
