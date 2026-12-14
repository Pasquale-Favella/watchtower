import * as Schema from 'effect/Schema'

import type { JsonRpcId } from '@/infrastructure/agent-harnesses/drivers/json-rpc.js'
import {
  isCodexOrchestratorTool,
  orchestrationReference,
  ORCHESTRATOR_MCP_SERVER,
} from '@/infrastructure/agent-harnesses/orchestration.js'
import type {
  AgentDriverEvent,
  AgentGoalState,
  AgentRequestDecision,
  AgentToolMetadata,
} from '@/shared/schemas/execution.js'
import type { AgentRunId, AgentSessionId } from '@/shared/schemas/workspace.js'

/**
 * Protocol translation for the Codex App Server driver: the native notification and request schemas, and pure
 * mappings from them to driver events and tool metadata, and from driver decisions back to native responses.
 * `reduceCodexTurn` and `reviewCodexRequest` decide what a notification or server request does to the active run and
 * return it as data; the process, the JSON-RPC client, channels and the run maps stay in driver.ts.
 */

export const ItemNotification = Schema.Struct({
  threadId: Schema.String,
  turnId: Schema.optional(Schema.String),
  item: Schema.Struct({
    id: Schema.optional(Schema.String),
    type: Schema.optional(Schema.String),
    text: Schema.optional(Schema.String),
    name: Schema.optional(Schema.String),
    command: Schema.optional(Schema.Union([Schema.String, Schema.Array(Schema.String)])),
    cwd: Schema.optional(Schema.String),
    status: Schema.optional(Schema.String),
    aggregatedOutput: Schema.optional(Schema.NullOr(Schema.String)),
    exitCode: Schema.optional(Schema.NullOr(Schema.Number)),
    durationMs: Schema.optional(Schema.NullOr(Schema.Number)),
    arguments: Schema.optional(Schema.Unknown),
    agentsStates: Schema.optional(
      Schema.Record(
        Schema.String,
        Schema.Struct({ status: Schema.String, message: Schema.optional(Schema.NullOr(Schema.String)) }),
      ),
    ),
    model: Schema.optional(Schema.NullOr(Schema.String)),
    prompt: Schema.optional(Schema.NullOr(Schema.String)),
    reasoningEffort: Schema.optional(Schema.NullOr(Schema.String)),
    receiverThreadIds: Schema.optional(Schema.Array(Schema.String)),
    agentThreadId: Schema.optional(Schema.String),
    agentPath: Schema.optional(Schema.String),
    kind: Schema.optional(Schema.String),
    query: Schema.optional(Schema.String),
    url: Schema.optional(Schema.String),
    tool: Schema.optional(Schema.String),
    // mcpToolCall items name their MCP server (verified against the app-server v2 ThreadItem schema).
    server: Schema.optional(Schema.String),
    path: Schema.optional(Schema.String),
    savedPath: Schema.optional(Schema.NullOr(Schema.String)),
    review: Schema.optional(Schema.String),
    results: Schema.optional(Schema.Unknown),
    error: Schema.optional(
      Schema.NullOr(Schema.Union([Schema.String, Schema.Struct({ message: Schema.optional(Schema.String) })])),
    ),
    result: Schema.optional(Schema.Unknown),
    changes: Schema.optional(
      Schema.Array(
        Schema.Struct({
          path: Schema.String,
          kind: Schema.Union([Schema.String, Schema.Struct({ type: Schema.String })]),
          diff: Schema.optional(Schema.String),
        }),
      ),
    ),
  }),
})

export const DeltaNotification = Schema.Struct({
  threadId: Schema.String,
  turnId: Schema.optional(Schema.String),
  delta: Schema.String,
  itemId: Schema.optional(Schema.String),
})

export const TurnStateNotification = Schema.Struct({
  threadId: Schema.String,
  turnId: Schema.optional(Schema.String),
  turn: Schema.Struct({ id: Schema.optional(Schema.String), status: Schema.optional(Schema.String) }),
})

const PlanNotification = Schema.Struct({
  threadId: Schema.String,
  turnId: Schema.optional(Schema.String),
  explanation: Schema.optional(Schema.NullOr(Schema.String)),
  plan: Schema.Array(
    Schema.Struct({ step: Schema.String, status: Schema.Literals(['pending', 'inProgress', 'completed']) }),
  ),
})

export const RequestDetails = Schema.Struct({
  threadId: Schema.String,
  // An MCP elicitation sends null when Codex could not tie it to a turn.
  turnId: Schema.optional(Schema.NullOr(Schema.String)),
  itemId: Schema.optional(Schema.String),
  cwd: Schema.optional(Schema.String),
  path: Schema.optional(Schema.String),
  paths: Schema.optional(Schema.Array(Schema.String)),
  command: Schema.optional(Schema.NullOr(Schema.Union([Schema.String, Schema.Array(Schema.String)]))),
  reason: Schema.optional(Schema.NullOr(Schema.String)),
  permissions: Schema.optional(Schema.Unknown),
  questions: Schema.optional(
    Schema.NullOr(
      Schema.Array(
        Schema.Struct({
          id: Schema.String,
          question: Schema.String,
          header: Schema.String,
          isOther: Schema.optional(Schema.Boolean),
          isSecret: Schema.optional(Schema.Boolean),
          multiSelect: Schema.optional(Schema.Boolean),
          options: Schema.optional(
            Schema.NullOr(Schema.Array(Schema.Struct({ label: Schema.String, description: Schema.String }))),
          ),
        }),
      ),
    ),
  ),
  prompt: Schema.optional(Schema.String),
  serverName: Schema.optional(Schema.String),
  message: Schema.optional(Schema.String),
  mode: Schema.optional(Schema.String),
  requestedSchema: Schema.optional(Schema.Unknown),
  _meta: Schema.optional(Schema.NullOr(Schema.Record(Schema.String, Schema.Unknown))),
})

export const ELICITATION_METHOD = 'mcpServer/elicitation/request'

const ApprovalFormSchema = Schema.Struct({ properties: Schema.optional(Schema.Record(Schema.String, Schema.Unknown)) })
const decodeUnknownOptionApprovalForm = Schema.decodeUnknownOption(ApprovalFormSchema)

/**
 * An MCP elicitation that asks only for consent: a form with no fields, which is how Codex asks before an MCP tool
 * call. A form that wants values or a URL is not an approval and is refused rather than answered for the user.
 */
export function approvalElicitation(
  details: Schema.Schema.Type<typeof RequestDetails>,
): { readonly serverName: string; readonly message: string; readonly params?: string } | undefined {
  if (!details.serverName || details.message === undefined) return undefined
  if (details.mode !== 'form' && details.mode !== 'openai/form' && details.mode !== 'openaiForm') return undefined
  const form = decodeUnknownOptionApprovalForm(details.requestedSchema ?? {})
  if (form._tag === 'None' || Object.keys(form.value.properties ?? {}).length > 0) return undefined
  const params = details._meta?.['tool_params']
  return {
    serverName: details.serverName,
    message: details.message,
    ...(params !== undefined ? { params: JSON.stringify(params) } : {}),
  }
}

export const PermissionRequestDetails = Schema.Struct({
  fileSystem: Schema.optional(
    Schema.NullOr(
      Schema.Struct({
        read: Schema.optional(Schema.NullOr(Schema.Array(Schema.String))),
        write: Schema.optional(Schema.NullOr(Schema.Array(Schema.String))),
        entries: Schema.optional(
          Schema.NullOr(
            Schema.Array(
              Schema.Struct({
                access: Schema.String,
                path: Schema.optional(Schema.String),
                pattern: Schema.optional(Schema.String),
              }),
            ),
          ),
        ),
      }),
    ),
  ),
  network: Schema.optional(Schema.Unknown),
})
const decodeUnknownOptionPermissionRequestDetails = Schema.decodeUnknownOption(PermissionRequestDetails)

const MAX_TOOL_OUTPUT_BYTES = 128 * 1024

export const decode = <A>(schema: Schema.Decoder<A>, value: unknown): A | undefined => {
  try {
    return Schema.decodeUnknownSync(schema)(value)
  } catch {
    return undefined
  }
}

const codexMcpResult = Schema.Struct({
  content: Schema.Array(Schema.Struct({ text: Schema.optional(Schema.String) })),
})
const decodeUnknownOptionCodexMcpResult = Schema.decodeUnknownOption(codexMcpResult)

/** Codex wraps MCP results as `{ content: [{ type: 'text', text }] }`; the text is the tool's JSON. */
function codexMcpResultText(result: unknown): string | undefined {
  const decoded = decodeUnknownOptionCodexMcpResult(result)
  if (decoded._tag === 'None') return undefined
  return decoded.value.content.find(part => part.text !== undefined)?.text
}

/** The pending native request fields a decision is answered against. */
export interface CodexPendingAnswer {
  readonly method: string
  readonly permissions?: unknown
  readonly questionOptions: ReadonlyMap<string, ReadonlyMap<string, string>>
  readonly customQuestionIds: ReadonlySet<string>
}

/** The native response a decision sends for a pending Codex request, or undefined when the decision does not fit it. */
export function responseFor(pending: CodexPendingAnswer, decision: AgentRequestDecision): unknown | undefined {
  if (pending.method === ELICITATION_METHOD) {
    if (decision.kind === 'approve' && (decision.optionId === undefined || decision.optionId === 'allow-once'))
      return { action: 'accept', content: {} }
    if (decision.kind === 'deny') return { action: 'decline' }
    if (decision.kind === 'cancel') return { action: 'cancel' }
    return undefined
  }
  if (pending.method === 'item/permissions/requestApproval') {
    if (decision.kind === 'approve' && (decision.optionId === undefined || decision.optionId === 'allow-once'))
      return { permissions: pending.permissions, scope: 'turn' }
    if (decision.kind === 'approve' && decision.optionId === 'allow-session')
      return { permissions: pending.permissions, scope: 'session' }
    if (decision.kind === 'deny' || decision.kind === 'cancel') return { permissions: {}, scope: 'turn' }
    return undefined
  }
  if (pending.method === 'item/tool/requestUserInput') {
    if (decision.kind !== 'answers') return undefined
    const answerEntries: Array<readonly [string, { readonly answers: ReadonlyArray<string> }]> = []
    for (const [questionId, answer] of Object.entries(decision.answers)) {
      const choices = pending.questionOptions.get(questionId)
      if (!choices) return undefined
      const values = Array.isArray(answer) ? answer : [answer]
      const nativeValues: string[] = []
      for (const value of values) {
        const nativeValue =
          choices.get(value) ??
          ((choices.size === 0 || pending.customQuestionIds.has(questionId)) && value.trim() ? value : undefined)
        if (nativeValue === undefined) return undefined
        nativeValues.push(nativeValue)
      }
      answerEntries.push([questionId, { answers: nativeValues }])
    }
    if (answerEntries.length !== pending.questionOptions.size) return undefined
    return { answers: Object.fromEntries(answerEntries) }
  }
  if (
    pending.method === 'item/commandExecution/requestApproval' ||
    pending.method === 'item/fileChange/requestApproval'
  ) {
    if (decision.kind === 'cancel') return { decision: 'cancel' }
    if (decision.kind === 'deny') return { decision: 'decline' }
    if (decision.kind === 'approve' && (decision.optionId === undefined || decision.optionId === 'allow-once'))
      return { decision: 'accept' }
    if (decision.kind === 'approve' && decision.optionId === 'allow-session') return { decision: 'acceptForSession' }
  }
  return undefined
}

export function codexRequestTool(
  method: string,
  details: Schema.Schema.Type<typeof RequestDetails>,
): AgentToolMetadata | undefined {
  if (method === 'item/permissions/requestApproval') {
    const permissions = decodeUnknownOptionPermissionRequestDetails(details.permissions)
    if (permissions._tag !== 'Some') return { category: 'other', ...(details.cwd ? { cwd: details.cwd } : {}) }
    const fileSystem = permissions.value.fileSystem
    const read = [
      ...(fileSystem?.read ?? []),
      ...(fileSystem?.entries ?? []).flatMap(entry =>
        entry.access === 'read' ? [entry.path, entry.pattern].flatMap(value => (value ? [value] : [])) : [],
      ),
    ]
    const write = [
      ...(fileSystem?.write ?? []),
      ...(fileSystem?.entries ?? []).flatMap(entry =>
        entry.access === 'write' ? [entry.path, entry.pattern].flatMap(value => (value ? [value] : [])) : [],
      ),
    ]
    const paths = [...new Set([...read, ...write])].slice(0, 32)
    const category = write.length
      ? 'fileWrite'
      : read.length
        ? 'fileRead'
        : permissions.value.network
          ? 'web'
          : 'command'
    return {
      category,
      ...(details.cwd ? { cwd: details.cwd } : {}),
      ...(paths.length ? { paths } : {}),
      description: boundedNativeText(JSON.stringify(details.permissions) ?? 'Requested additional permissions.', 2048),
    }
  }
  const category = method === 'item/commandExecution/requestApproval' ? 'command' : 'fileWrite'
  const command = typeof details.command === 'string' ? details.command : details.command?.join(' ')
  const paths = [...(details.paths ?? []), ...(details.path ? [details.path] : [])]
  return {
    category,
    ...(command ? { command: boundedNativeText(command, 2048) } : {}),
    ...(details.cwd ? { cwd: details.cwd } : {}),
    ...(paths.length ? { paths: [...new Set(paths)].slice(0, 32) } : {}),
    ...(details.reason ? { description: boundedNativeText(details.reason, 2048) } : {}),
  }
}

export function notificationEvent(
  method: string,
  params: unknown,
  turnId: string | undefined,
): AgentDriverEvent | undefined {
  if (method === 'turn/plan/updated') {
    const plan = decode(PlanNotification, params)
    if (plan)
      return {
        kind: 'planUpdated',
        entries: plan.plan.map(entry => ({ content: entry.step, status: entry.status })),
        ...(plan.explanation ? { explanation: plan.explanation } : {}),
      }
  }
  if (method === 'turn/started') return { kind: 'turnStarted', ...(turnId ? { nativeTurnId: turnId } : {}) }
  if (method === 'turn/completed') {
    const turn = decode(TurnStateNotification, params)?.turn
    if (turn?.status === 'completed') return { kind: 'turnCompleted', ...(turnId ? { nativeTurnId: turnId } : {}) }
    if (turn?.status === 'interrupted') return { kind: 'turnInterrupted', ...(turnId ? { nativeTurnId: turnId } : {}) }
    if (turn?.status === 'failed')
      return {
        kind: 'turnFailed',
        ...(turnId ? { nativeTurnId: turnId } : {}),
        message: 'Codex reported that the turn failed.',
      }
    return { kind: 'nativeNotice', message: 'Codex ended a turn with an unrecognized status; no success was inferred.' }
  }
  if (method === 'turn/interrupted') return { kind: 'turnInterrupted', ...(turnId ? { nativeTurnId: turnId } : {}) }
  if (method === 'turn/failed')
    return {
      kind: 'turnFailed',
      ...(turnId ? { nativeTurnId: turnId } : {}),
      message: 'Codex reported that the turn failed.',
    }
  const delta = decode(DeltaNotification, params)
  if (method === 'item/agentMessage/delta' && delta)
    return { kind: 'textDelta', text: delta.delta, ...(delta.itemId ? { itemId: delta.itemId } : {}) }
  if ((method === 'item/reasoning/summaryTextDelta' || method === 'item/reasoning/textDelta') && delta)
    return { kind: 'reasoningDelta', text: delta.delta, ...(delta.itemId ? { itemId: delta.itemId } : {}) }
  if (method === 'item/commandExecution/outputDelta' && delta?.itemId)
    return { kind: 'toolUpdated', toolCallId: delta.itemId, output: delta.delta, append: true }
  const item = decode(ItemNotification, params)
  const agentThreadId = item?.item.agentThreadId
  if (item?.item.type === 'subAgentActivity' && agentThreadId) {
    const activity = item.item
    const toolCallId = `delegate:${agentThreadId}`
    const child = {
      id: agentThreadId,
      status: activity.kind === 'completed' ? 'completed' : activity.kind === 'interrupted' ? 'interrupted' : 'running',
    }
    const details = {
      category: 'subagent' as const,
      description: activity.agentPath ?? 'Delegated agent',
      delegate: { action: 'delegate', children: [child] },
    }
    if (method === 'item/started' && activity.kind === 'started')
      return { kind: 'toolStarted', toolCallId, name: 'Delegated agent', ...details }
    if (method === 'item/completed' && (activity.kind === 'completed' || activity.kind === 'interrupted'))
      return { kind: 'toolCompleted', toolCallId, name: 'Delegated agent', ...details }
    if (method === 'item/started' && activity.kind === 'interacted')
      return { kind: 'toolUpdated', toolCallId, name: 'Delegated agent', ...details }
  }
  if (method === 'item/completed' && item?.item.type) {
    const completed = item.item
    if (completed.type === 'imageView' || completed.type === 'imageGeneration') {
      if (completed.status === 'failed') return { kind: 'nativeNotice', message: 'Image generation failed.' }
      const path = completed.savedPath ?? completed.path
      if (path)
        return {
          kind: 'media',
          mediaType: 'image/png',
          url: path,
          ...(completed.id ? { itemId: completed.id } : {}),
          alt: completed.type === 'imageView' ? 'Viewed image' : 'Generated image',
        }
      if (
        typeof completed.result === 'string' &&
        completed.result.length < 60000 &&
        /^[A-Za-z0-9+/]+={0,2}$/.test(completed.result)
      )
        return {
          kind: 'media',
          mediaType: 'image/png',
          url: `data:image/png;base64,${completed.result}`,
          ...(completed.id ? { itemId: completed.id } : {}),
          alt: 'Generated image',
        }
      return { kind: 'nativeNotice', message: 'Generated image has no available preview.' }
    }
    if (completed.type === 'contextCompaction') return { kind: 'nativeNotice', message: 'Agent context compacted.' }
    if (completed.type === 'enteredReviewMode' || completed.type === 'exitedReviewMode')
      return {
        kind: 'nativeNotice',
        message:
          (completed.review ? boundedNativeText(completed.review, 16000) : undefined) ||
          (completed.type === 'enteredReviewMode' ? 'Agent started a review.' : 'Agent finished the review.'),
      }
  }
  const toolTypes = new Set([
    'commandExecution',
    'fileChange',
    'mcpToolCall',
    'dynamicToolCall',
    'collabAgentToolCall',
    'webSearch',
  ])
  if (method === 'item/started' && item?.item.id && item.item.type && toolTypes.has(item.item.type)) {
    return {
      kind: 'toolStarted',
      toolCallId: item.item.id,
      name: codexToolName(item.item),
      ...codexToolDetails(item.item),
    }
  }
  if (method === 'item/completed' && item?.item.id && item.item.type && toolTypes.has(item.item.type)) {
    const completed = item.item
    let output = completed.aggregatedOutput ?? undefined
    if (output === undefined && completed.result !== undefined) output = JSON.stringify(completed.result)
    if (output === undefined && completed.results !== undefined) output = JSON.stringify(completed.results)
    const failed =
      completed.status === 'failed' ||
      (completed.exitCode != null && completed.exitCode !== 0) ||
      completed.error != null
    const orchestration =
      completed.type === 'mcpToolCall' && isCodexOrchestratorTool(completed.server, completed.tool)
        ? orchestrationReference(codexMcpResultText(completed.result))
        : undefined
    return {
      kind: 'toolCompleted',
      toolCallId: item.item.id,
      name: codexToolName(completed),
      ...codexToolDetails(completed),
      ...(orchestration ? { orchestration } : {}),
      ...(output !== undefined ? { output: boundedNativeText(output, MAX_TOOL_OUTPUT_BYTES) } : {}),
      ...(failed
        ? {
            error:
              typeof completed.error === 'string'
                ? completed.error
                : (completed.error?.message ?? 'Tool execution failed.'),
          }
        : {}),
    }
  }
  return undefined
}

export function boundedNativeText(value: string, limit = 8000): string {
  if (new TextEncoder().encode(value).byteLength <= limit) return value
  let end = Math.min(value.length, limit)
  while (new TextEncoder().encode(value.slice(0, end)).byteLength > limit - 32) end -= Math.max(1, Math.floor(end / 8))
  return `${value.slice(0, end)}\n… [truncated]`
}

/** An orchestration call keeps its tool name, so the timeline can tell a start from a status read. */
function codexToolName(item: Schema.Schema.Type<typeof ItemNotification>['item']): string {
  if (item.type === 'mcpToolCall' && item.tool && isCodexOrchestratorTool(item.server, item.tool)) return item.tool
  return item.name?.trim() || item.type || 'tool'
}

function codexToolDetails(
  item: Schema.Schema.Type<typeof ItemNotification>['item'],
): AgentToolMetadata & { input?: string } {
  const categoryByType = {
    commandExecution: 'command',
    fileChange: 'fileWrite',
    mcpToolCall: 'mcp',
    dynamicToolCall: 'mcp',
    collabAgentToolCall: 'subagent',
    webSearch: 'web',
  } as const
  const category =
    item.type === 'mcpToolCall' && isCodexOrchestratorTool(item.server, item.tool)
      ? 'delegation'
      : categoryByType[item.type as keyof typeof categoryByType]
  const command = typeof item.command === 'string' ? item.command : item.command?.join(' ')
  const changes = item.changes?.slice(0, 16).flatMap((change): NonNullable<AgentToolMetadata['changes']>[number][] => {
    const kind = typeof change.kind === 'string' ? change.kind : change.kind.type
    if (kind !== 'add' && kind !== 'delete' && kind !== 'update') return []
    return [{ path: change.path, kind, ...(change.diff ? { diff: boundedNativeText(change.diff, 1500) } : {}) }]
  })
  const delegate =
    item.type === 'collabAgentToolCall'
      ? {
          ...(item.tool ? { action: item.tool } : {}),
          ...(item.model ? { model: item.model } : {}),
          ...(item.reasoningEffort ? { reasoningEffort: item.reasoningEffort } : {}),
          children: (item.receiverThreadIds ?? Object.keys(item.agentsStates ?? {})).slice(0, 32).map(id => ({
            id,
            status: item.agentsStates?.[id]?.status ?? 'pending',
            ...(item.agentsStates?.[id]?.message
              ? { message: boundedNativeText(item.agentsStates[id].message, 1024) }
              : {}),
          })),
        }
      : undefined
  return {
    ...(category ? { category } : {}),
    ...(command ? { command: boundedNativeText(command) } : {}),
    ...(item.cwd ? { cwd: item.cwd } : {}),
    ...(item.arguments !== undefined ? { input: boundedNativeText(JSON.stringify(item.arguments) ?? '') } : {}),
    ...(item.exitCode !== undefined && item.exitCode !== null ? { exitCode: item.exitCode } : {}),
    ...(item.durationMs !== undefined && item.durationMs !== null ? { durationMs: item.durationMs } : {}),
    ...(item.query ? { description: item.query } : {}),
    ...(item.prompt ? { description: boundedNativeText(item.prompt, 2048) } : {}),
    ...(delegate ? { delegate } : {}),
    ...(item.url ? { url: item.url } : {}),
    ...(changes?.length ? { changes, paths: changes.map(change => change.path) } : {}),
  }
}

export function isTerminalEvent(event: AgentDriverEvent): boolean {
  return event.kind === 'turnCompleted' || event.kind === 'turnInterrupted' || event.kind === 'turnFailed'
}

/** Events above this size (or tool output above `MAX_INLINE_TOOL_OUTPUT_BYTES`) are split. Mirrors the run channel. */
export const MAX_CODEX_EVENT_BYTES = 64 * 1024
const MAX_INLINE_TOOL_OUTPUT_BYTES = 16000
const TOOL_OUTPUT_CHUNK_SIZE = 8192
/** Native requests held at once across a connection; more are refused. */
export const MAX_PENDING_NATIVE_REQUESTS = 128

const GoalNotification = Schema.Struct({
  threadId: Schema.String,
  goal: Schema.optional(Schema.NullOr(Schema.Unknown)),
})
const GoalClearedNotification = Schema.Struct({ threadId: Schema.String })

/** A thread goal notification: the raw native goal to normalize, or the goal cleared. */
export type CodexGoalNotification =
  { readonly _tag: 'GoalUpdated'; readonly nativeGoal: unknown } | { readonly _tag: 'GoalCleared' }

export function codexGoalNotification(method: string, params: unknown): CodexGoalNotification | undefined {
  if (method === 'thread/goal/updated') {
    const notification = decode(GoalNotification, params)
    return notification ? { _tag: 'GoalUpdated', nativeGoal: notification.goal } : undefined
  }
  if (method === 'thread/goal/cleared')
    return decode(GoalClearedNotification, params) ? { _tag: 'GoalCleared' } : undefined
  return undefined
}

/** The active run's turn fields the reducer reads and moves. */
export interface CodexTurnState {
  /** The native turn the run follows; set by the first notification that names one. */
  readonly nativeTurnId: string | undefined
  /** The thread goal while the run pursues one; its native turns then come and go inside the run. */
  readonly goal: AgentGoalState | null | undefined
}

export interface CodexTurnContext {
  readonly nativeSessionId: string
  readonly generation: number
}

/** What one turn notification does to the active run. */
export type CodexTurnStep =
  /** Another turn's notification, or one a goal run does not follow. Nothing changes. */
  | { readonly _tag: 'Ignore' }
  /** Offer the events in order, then: keep the run open, end it (a terminal event was emitted), or fail it because
   *  Codex ended the turn with a status the driver does not know (never inferred as success). */
  | {
      readonly _tag: 'Emit'
      readonly events: ReadonlyArray<AgentDriverEvent>
      readonly end: 'open' | 'terminal' | 'unrecognized-status'
    }
  /** A goal run's native turn ended: offer the event, then re-read the goal to settle the run. */
  | {
      readonly _tag: 'GoalTurnEnded'
      readonly event: AgentDriverEvent
      readonly nativeTurnId: string
      readonly status: 'completed' | 'interrupted' | 'failed'
    }

const TERMINAL_TURN_METHODS = new Set(['turn/completed', 'turn/interrupted', 'turn/failed'])

/** Large tool output goes as `toolUpdated` chunks before the completion, so no single event outgrows the channel. */
function chunkedToolCompletion(event: AgentDriverEvent): ReadonlyArray<AgentDriverEvent> {
  if (
    event.kind !== 'toolCompleted' ||
    event.output === undefined ||
    (new TextEncoder().encode(event.output).byteLength <= MAX_INLINE_TOOL_OUTPUT_BYTES &&
      new TextEncoder().encode(JSON.stringify(event)).byteLength <= MAX_CODEX_EVENT_BYTES)
  )
    return [event]
  const { output, ...completed } = event
  const events: AgentDriverEvent[] = []
  for (let offset = 0; offset < output.length; offset += TOOL_OUTPUT_CHUNK_SIZE)
    events.push({
      kind: 'toolUpdated',
      toolCallId: completed.toolCallId,
      output: output.slice(offset, offset + TOOL_OUTPUT_CHUNK_SIZE),
      append: offset > 0,
    })
  events.push(completed)
  return events
}

/**
 * Folds one turn notification (already known to belong to the active, accepted run) into the run's turn state.
 * `nativeTurnId` is the turn the notification names, if any.
 */
export function reduceCodexTurn(
  state: CodexTurnState,
  method: string,
  params: unknown,
  nativeTurnId: string | undefined,
  context: CodexTurnContext,
): { readonly state: CodexTurnState; readonly step: CodexTurnStep } {
  const ignore = { state, step: { _tag: 'Ignore' } } as const
  if (state.goal?.status === 'active' && method === 'turn/started') {
    if (!nativeTurnId || state.nativeTurnId) return ignore
    return {
      state: { ...state, nativeTurnId },
      step: {
        _tag: 'Emit',
        events: [
          {
            kind: 'goalTurnStarted',
            nativeSessionId: context.nativeSessionId,
            generation: context.generation,
            nativeTurnId,
          },
        ],
        end: 'open',
      },
    }
  }
  if (state.goal && TERMINAL_TURN_METHODS.has(method)) {
    if (!nativeTurnId || nativeTurnId !== state.nativeTurnId) return ignore
    const status =
      method === 'turn/interrupted'
        ? 'interrupted'
        : method === 'turn/failed'
          ? 'failed'
          : decode(TurnStateNotification, params)?.turn?.status
    if (status !== 'completed' && status !== 'interrupted' && status !== 'failed') return ignore
    return {
      state: { ...state, nativeTurnId: undefined },
      step: {
        _tag: 'GoalTurnEnded',
        nativeTurnId,
        status,
        event: {
          kind: 'goalTurnCompleted',
          nativeSessionId: context.nativeSessionId,
          generation: context.generation,
          nativeTurnId,
          status,
        },
      },
    }
  }
  if (nativeTurnId && state.nativeTurnId && nativeTurnId !== state.nativeTurnId) return ignore
  const turnId = nativeTurnId ?? state.nativeTurnId
  const next = turnId === state.nativeTurnId ? state : { ...state, nativeTurnId: turnId }
  const translated = notificationEvent(method, params, turnId)
  if (!translated) return { state: next, step: { _tag: 'Emit', events: [], end: 'open' } }
  return {
    state: next,
    step: {
      _tag: 'Emit',
      events: chunkedToolCompletion(translated),
      end:
        translated.kind === 'nativeNotice' && method === 'turn/completed'
          ? 'unrecognized-status'
          : isTerminalEvent(translated)
            ? 'terminal'
            : 'open',
    },
  }
}

/**
 * How a goal run continues after one of its native turns ended and the goal was re-read: `undefined` while the goal
 * stays active (and no interrupt was asked), otherwise the run's terminal event.
 */
export function codexGoalSettlement(
  goal: AgentGoalState | null,
  turnStatus: 'completed' | 'interrupted' | 'failed',
  interruptRequested: boolean,
  nativeTurnId: string,
): AgentDriverEvent | undefined {
  if (goal?.status === 'active' && !interruptRequested) return undefined
  if (goal?.status === 'complete') return { kind: 'turnCompleted', nativeTurnId }
  if (
    goal?.status === 'blocked' ||
    goal?.status === 'usageLimited' ||
    goal?.status === 'budgetLimited' ||
    turnStatus === 'failed'
  )
    return { kind: 'turnFailed', nativeTurnId, message: `Codex goal ended with status ${goal?.status ?? turnStatus}.` }
  return { kind: 'turnInterrupted', nativeTurnId }
}

/** A native request held until the user answers it. */
export interface CodexPendingRequest extends CodexPendingAnswer {
  readonly nativeId: JsonRpcId
  readonly runId: AgentRunId
  readonly generation: number
  readonly threadId: string
  readonly nativeTurnId: string
}

/** The active run a server request is reviewed against. */
export interface CodexRequestRun {
  readonly id: AgentRunId
  readonly generation: number
  readonly nativeTurnId: string | undefined
  readonly failed: boolean
}

export type CodexRequestReview =
  /** Refuse the request; never infer approval. */
  | { readonly _tag: 'Reject' }
  /** Hold the request and show the user the card. */
  | {
      readonly _tag: 'Pending'
      readonly requestId: string
      readonly pending: CodexPendingRequest
      readonly event: AgentDriverEvent
    }

const SUPPORTED_REQUEST_METHODS = new Set([
  'item/commandExecution/requestApproval',
  'item/fileChange/requestApproval',
  'item/permissions/requestApproval',
  'item/tool/requestUserInput',
])

/** Decides whether a Codex server request can be shown for the active run, and builds the held request and its card. */
export function reviewCodexRequest(input: {
  readonly method: string
  readonly nativeId: JsonRpcId
  readonly details: Schema.Schema.Type<typeof RequestDetails>
  readonly session: { readonly nativeSessionId: string; readonly sessionId: AgentSessionId }
  readonly run: CodexRequestRun
  readonly pendingCount: number
}): CodexRequestReview {
  const { method, nativeId, details, session, run } = input
  const elicitation = method === ELICITATION_METHOD ? approvalElicitation(details) : undefined
  if (
    run.failed ||
    (!SUPPORTED_REQUEST_METHODS.has(method) && elicitation === undefined) ||
    !run.nativeTurnId ||
    // An elicitation may arrive without a turn; it then belongs to the thread's active Run.
    (elicitation
      ? details.turnId != null && details.turnId !== run.nativeTurnId
      : details.turnId !== run.nativeTurnId) ||
    (method === 'item/permissions/requestApproval' &&
      decodeUnknownOptionPermissionRequestDetails(details.permissions)._tag !== 'Some') ||
    input.pendingCount >= MAX_PENDING_NATIVE_REQUESTS
  )
    return { _tag: 'Reject' }
  const requestId = `${session.nativeSessionId}:${String(nativeId)}`
  const questionOptions = new Map(
    (details.questions ?? []).map(question => [
      question.id,
      new Map(
        (question.options ?? []).flatMap((option, optionIndex) => [
          [`${option.label}:${optionIndex}`, option.label],
          [option.label, option.label],
        ]),
      ),
    ]),
  )
  const pending: CodexPendingRequest = {
    nativeId,
    runId: run.id,
    generation: run.generation,
    threadId: session.nativeSessionId,
    nativeTurnId: run.nativeTurnId,
    method,
    ...(method === 'item/permissions/requestApproval' ? { permissions: details.permissions } : {}),
    questionOptions,
    customQuestionIds: new Set(
      (details.questions ?? [])
        .filter(question => question.isOther === true || !question.options?.length)
        .map(question => question.id),
    ),
  }
  const questionRequest = method === 'item/tool/requestUserInput'
  const permissionRequest = method === 'item/permissions/requestApproval'
  const questions = questionRequest
    ? (details.questions ?? []).map(question => ({
        id: question.id,
        prompt: question.question,
        header: question.header,
        allowCustomAnswer: question.isOther === true || !question.options?.length,
        ...(question.isSecret !== undefined ? { isSecret: question.isSecret } : {}),
        multiSelect: question.multiSelect ?? false,
        options: (question.options ?? []).map((option, optionIndex) => ({
          id: `${option.label}:${optionIndex}`,
          label: option.label,
          description: option.description,
        })),
      }))
    : []
  const requestTool = elicitation
    ? {
        category: elicitation.serverName === ORCHESTRATOR_MCP_SERVER ? ('delegation' as const) : ('mcp' as const),
        description: boundedNativeText(
          elicitation.params ? `${elicitation.message}\n${elicitation.params}` : elicitation.message,
          2048,
        ),
      }
    : codexRequestTool(method, details)
  const allowOnce = {
    id: 'allow-once',
    label: 'Allow once',
    scope: 'once' as const,
    kind: 'allow' as const,
    decision: { kind: 'approve' as const, optionId: 'allow-once' },
  }
  const declineAndCancel = [
    { id: 'decline', label: 'Decline', kind: 'deny' as const, decision: { kind: 'deny' as const } },
    { id: 'cancel', label: 'Cancel turn', kind: 'deny' as const, decision: { kind: 'cancel' as const } },
  ]
  const approvalOptions = questionRequest
    ? undefined
    : elicitation
      ? [allowOnce, ...declineAndCancel]
      : [
          allowOnce,
          {
            id: 'allow-session',
            label: 'Allow for this session',
            scope: 'session' as const,
            kind: 'allowAlways' as const,
            decision: { kind: 'approve' as const, optionId: 'allow-session' },
          },
          ...declineAndCancel,
        ]
  return {
    _tag: 'Pending',
    requestId,
    pending,
    event: {
      kind: 'requestPending',
      request: {
        requestId,
        runId: run.id,
        generation: run.generation,
        kind: questionRequest ? 'question' : 'approval',
        prompt:
          elicitation?.message ??
          details.prompt ??
          details.reason ??
          (typeof details.command === 'string'
            ? details.command
            : (details.command?.join(' ') ??
              (permissionRequest ? 'Codex requests additional permissions.' : 'Codex requests permission.'))),
        ...(details.itemId ? { toolCallId: details.itemId } : {}),
        ...(requestTool ? { tool: requestTool } : {}),
        ...(approvalOptions ? { options: approvalOptions } : {}),
        questions,
        sessionId: session.sessionId,
        nativeRequestId: String(nativeId),
      },
    },
  }
}
