import * as Option from 'effect/Option'
import * as Schema from 'effect/Schema'

import { chatMessageSenderSchema } from '@/shared/schemas/chat-messages.js'
import type { DelegationWakeMessage } from '@/shared/schemas/delegation.js'
import {
  type AgentDriverEvent,
  agentDriverEventSchema,
  type AgentPlanEntry,
  type AgentRequest,
  type AgentRequestDecision,
  type AgentToolMetadata,
  agentToolMetadataSchema,
} from '@/shared/schemas/execution.js'
import type { ConversationId } from '@/shared/schemas/workspace.js'
import type { WorkspaceRunContext } from '@/shared/schemas/workspace-store.js'
import {
  type ConversationHandoffData,
  conversationHandoffDataSchema,
  workspaceConversationMessageSchema,
  type WorkspaceConversationPageItem,
  type WorkspaceExecutionEvent,
  workspaceExecutionEventSchema,
  type WorkspacePayloadReference,
} from '@/shared/schemas/workspace-store.js'

import type { WorkspaceRequest } from '../lib.js'

const decodeUnknownOptionWorkspaceConversationMessage = Schema.decodeUnknownOption(workspaceConversationMessageSchema)

const decodeUnknownOptionWorkspaceExecutionEvent = Schema.decodeUnknownOption(workspaceExecutionEventSchema)

const decodeUnknownOptionStructEventAgentDriverEvent = Schema.decodeUnknownOption(
  Schema.Struct({ event: agentDriverEventSchema }),
)

const decodeUnknownSyncAgentToolMetadata = Schema.decodeUnknownSync(agentToolMetadataSchema)

const decodeUnknownOptionConversationHandoffData = Schema.decodeUnknownOption(conversationHandoffDataSchema)

/** One side of a handoff: the connection's display name and the model it ran, when known. */
export interface HandoffEndpoint {
  readonly connectionId: string
  readonly connection: string
  readonly model: string | undefined
}

/** Source and target of a handoff notice. An unavailable source is `null` so its stale connection never shows. */
export function handoffEndpoints(
  handoff: ConversationHandoffData,
  connectionLabels: ReadonlyMap<string, string>,
): { readonly source: HandoffEndpoint | null; readonly target: HandoffEndpoint } {
  const endpoint = (connectionId: string, model: string | null | undefined): HandoffEndpoint => ({
    connectionId,
    connection: connectionLabels.get(connectionId) ?? connectionId,
    model: model?.trim() || undefined,
  })
  return {
    source:
      handoff.sourceConnectionStatus === 'unavailable'
        ? null
        : endpoint(handoff.sourceConnectionId, handoff.sourceModelId),
    target: endpoint(handoff.targetConnectionId, handoff.targetModelId),
  }
}

/** Merge durable pages by event sequence, keeping the earliest user-message association. */
export function mergeConversationItems(
  current: readonly WorkspaceConversationPageItem[],
  incoming: readonly WorkspaceConversationPageItem[],
): WorkspaceConversationPageItem[] {
  const bySequence = new Map(current.map(item => [item.event.sequence, item]))
  for (const item of incoming) {
    const prior = bySequence.get(item.event.sequence)
    bySequence.set(item.event.sequence, prior?.userMessage ? prior : item)
  }
  return [...bySequence.values()].sort((a, b) => a.event.sequence - b.event.sequence)
}

export type ConversationTurnBlock =
  | { readonly kind: 'text'; readonly text: string; readonly itemId: string | null; readonly sequence: number }
  | {
      readonly kind: 'thinking'
      readonly text: string
      readonly itemId: string | null
      readonly sequence: number
      readonly streaming: boolean
    }
  | ({
      readonly kind: 'tool'
      readonly toolCallId: string
      readonly name: string
      readonly input: string | null
      readonly output: string | null
      readonly error: string | null
      readonly status: 'running' | 'completed' | 'failed' | 'unknown'
      readonly continued: boolean
      readonly sequence: number
    } & AgentToolMetadata)
  | {
      readonly kind: 'plan'
      readonly entries: readonly AgentPlanEntry[]
      readonly explanation: string | null
      readonly itemId: string | null
      readonly sequence: number
    }
  | {
      readonly kind: 'media'
      readonly itemId: string | null
      readonly mediaType: string
      readonly url: string
      readonly alt: string
      readonly sequence: number
    }
  | {
      readonly kind: 'unavailable'
      readonly sequence: number
      readonly reference: WorkspacePayloadReference | null
    }
  | {
      readonly kind: 'request'
      readonly requestId: string
      /** Null when the pending record was not loaded and only its resolution is known. */
      readonly requestKind: 'approval' | 'question' | null
      readonly prompt: string | null
      readonly outcome: ConversationRequestOutcome
      readonly request?: AgentRequest
      readonly decision?: AgentRequestDecision
      readonly sequence: number
    }
  | { readonly kind: 'notice'; readonly event: AgentDriverEvent; readonly sequence: number }

export type ConversationRequestOutcome = 'pending' | 'approved' | 'declined' | 'cancelled' | 'answered'

function requestOutcome(decision: AgentRequestDecision): ConversationRequestOutcome {
  switch (decision.kind) {
    case 'approve':
      return 'approved'
    case 'deny':
      return 'declined'
    case 'cancel':
      return 'cancelled'
    case 'answers':
      return 'answered'
  }
}

/** The data of a steer that delivered another chat's message. Other steers carry only their command id. */
const chatSteerDataSchema = Schema.Struct({
  commandId: Schema.String,
  chatSender: chatMessageSenderSchema,
  message: Schema.String,
})
const decodeUnknownOptionChatSteerData = Schema.decodeUnknownOption(chatSteerDataSchema)

export interface ConversationUserMessage {
  readonly kind: 'user'
  readonly id: string
  readonly sequence: number
  readonly message: NonNullable<WorkspaceConversationPageItem['userMessage']>
}

export interface ConversationAssistantTurn {
  readonly kind: 'assistant'
  readonly id: string
  readonly runId: WorkspaceExecutionEvent['runId']
  readonly generation: number
  readonly nativeTurnId: string | null
  readonly sequence: number
  /** Occurrence of the turn's first durable record, shown as its timestamp. */
  readonly occurredAt: string
  /** Run facts as of the last loaded record for this Run and generation. */
  readonly run: ConversationRun
  readonly blocks: readonly ConversationTurnBlock[]
  readonly audit: readonly WorkspaceExecutionEvent[]
}

export interface ConversationStatusNotice {
  readonly kind: 'status'
  readonly notice?: 'newSession' | 'contextHandoff' | 'delegationWake'
  readonly handoff?: ConversationHandoffData | undefined
  readonly fromConnectionId?: string | undefined
  readonly toConnectionId?: string | undefined
  /** The settled Delegated Task a `delegationWake` notice reports. */
  readonly delegation?: DelegationWakeMessage | undefined
  readonly id: string
  readonly sequence: number
  readonly event: WorkspaceExecutionEvent
}

export type ConversationEntry = ConversationUserMessage | ConversationAssistantTurn | ConversationStatusNotice

export type ConversationRunStatus =
  | 'queued'
  | 'starting'
  | 'active'
  | 'awaitingInput'
  | 'interrupting'
  | 'completed'
  | 'interrupted'
  | 'failed'
  | 'uncertain'
  | 'recoveryRequired'

export interface ConversationRun {
  readonly runId: WorkspaceExecutionEvent['runId']
  readonly generation: number
  readonly status: ConversationRunStatus
  /** Occurrence of runStarted (or dispatchClaimed); null when that record is not loaded. */
  readonly startedAt: string | null
  /** Occurrence of the first loaded record for the Run, the fallback clock for live elapsed time. */
  readonly observedAt: string | null
  /** Occurrence of the record that settled the Run, when loaded. */
  readonly settledAt: string | null
  readonly pendingRequestKind: 'approval' | 'question' | null
  readonly lastOutput: 'reasoning' | 'text' | 'tool' | null
}

/** The live state of the most recent Run, when it has not settled. */
export interface ConversationActivity {
  readonly runId: WorkspaceExecutionEvent['runId']
  readonly generation: number
  readonly label: 'working' | 'thinking' | 'awaitingAnswer' | 'awaitingApproval'
  /** Start used for the elapsed ticker. */
  readonly since: string | null
}

export interface ConversationProjection {
  readonly entries: ConversationEntry[]
  readonly activity: ConversationActivity | null
}

const terminalRunStatuses = new Set<ConversationRunStatus>([
  'completed',
  'interrupted',
  'failed',
  'uncertain',
  'recoveryRequired',
])

export function isActiveRunStatus(status: ConversationRunStatus): boolean {
  return !terminalRunStatuses.has(status)
}

interface MutableRun {
  readonly runId: WorkspaceExecutionEvent['runId']
  readonly generation: number
  status: ConversationRunStatus
  startedAt: string | null
  observedAt: string | null
  settledAt: string | null
  readonly pending: Map<string, 'approval' | 'question'>
  lastOutput: ConversationRun['lastOutput']
  lastSequence: number
}

type MutableAssistantTurn = Omit<ConversationAssistantTurn, 'blocks' | 'audit' | 'run' | 'nativeTurnId'> & {
  readonly blocks: ConversationTurnBlock[]
  readonly audit: WorkspaceExecutionEvent[]
  identityKey: string
  readonly runKey: string
  nativeTurnId: string | null
  terminal: boolean
}

function runKeyFor(event: WorkspaceExecutionEvent): string {
  return `${event.runId}:${event.generation}`
}

function transitionRun(run: MutableRun, status: ConversationRunStatus, occurredAt: string, reopen = false): void {
  if (terminalRunStatuses.has(run.status) && !terminalRunStatuses.has(status) && !reopen) return
  run.status = status
  run.settledAt = terminalRunStatuses.has(status) ? occurredAt : null
}

/** Folds one durable record into its Run's lifecycle. Terminal states hold until a new native turn starts. */
function observeRun(
  runs: Map<string, MutableRun>,
  event: WorkspaceExecutionEvent,
  driver: AgentDriverEvent | null,
): void {
  const key = runKeyFor(event)
  const run: MutableRun = runs.get(key) ?? {
    runId: event.runId,
    generation: event.generation,
    status: 'active',
    startedAt: null,
    observedAt: event.occurredAt,
    settledAt: null,
    pending: new Map(),
    lastOutput: null,
    lastSequence: event.sequence,
  }
  runs.set(key, run)
  run.lastSequence = event.sequence
  switch (event.kind) {
    case 'runQueued':
      transitionRun(run, 'queued', event.occurredAt)
      return
    case 'dispatchClaimed':
      transitionRun(run, 'starting', event.occurredAt)
      run.startedAt ??= event.occurredAt
      return
    case 'runStarted':
      transitionRun(run, 'active', event.occurredAt)
      run.startedAt ??= event.occurredAt
      return
    case 'runInterruptRequested':
      transitionRun(run, 'interrupting', event.occurredAt)
      return
    case 'runFailed':
      transitionRun(run, 'failed', event.occurredAt)
      return
    case 'runUncertain':
      transitionRun(run, 'uncertain', event.occurredAt)
      return
    case 'runRecoveryRequired':
      transitionRun(run, 'recoveryRequired', event.occurredAt)
      return
    case 'driverEvent':
      break
    case 'contextHandoff':
    case 'sideChatBringBack':
    case 'requestResponseRecorded':
    case 'requestResponseSettled':
    case 'steerRecorded':
    case 'steerSettled':
      return
  }
  if (!driver) return
  switch (driver.kind) {
    case 'turnStarted':
      transitionRun(run, 'active', event.occurredAt, true)
      run.startedAt ??= event.occurredAt
      run.lastOutput = null
      if (run.pending.size > 0) transitionRun(run, 'awaitingInput', event.occurredAt)
      break
    case 'turnCompleted':
      transitionRun(run, 'completed', event.occurredAt)
      break
    case 'turnInterrupted':
      transitionRun(run, 'interrupted', event.occurredAt)
      break
    case 'turnFailed':
      transitionRun(run, 'failed', event.occurredAt)
      break
    case 'requestPending':
      run.pending.set(driver.request.requestId, driver.request.kind)
      transitionRun(run, 'awaitingInput', event.occurredAt)
      break
    case 'requestResolved':
      run.pending.delete(driver.requestId)
      if (run.pending.size === 0 && run.status === 'awaitingInput') transitionRun(run, 'active', event.occurredAt)
      break
    case 'reasoningDelta':
      run.lastOutput = 'reasoning'
      break
    case 'textDelta':
      run.lastOutput = 'text'
      break
    case 'toolStarted':
    case 'toolUpdated':
    case 'toolCompleted':
      run.lastOutput = 'tool'
      break
    case 'media':
    case 'capabilitiesUpdated':
    case 'goalUpdated':
    case 'goalTurnStarted':
    case 'goalTurnCompleted':
    case 'planUpdated':
    case 'sessionMetadataUpdated':
    case 'usageReported':
    case 'nativeNotice':
      break
  }
}

function snapshotRun(run: MutableRun): ConversationRun {
  const pending = [...run.pending.values()]
  return {
    runId: run.runId,
    generation: run.generation,
    status: run.status,
    startedAt: run.startedAt,
    observedAt: run.observedAt,
    settledAt: run.settledAt,
    pendingRequestKind: pending.at(-1) ?? null,
    lastOutput: run.lastOutput,
  }
}

function activityFor(runs: ReadonlyMap<string, MutableRun>): ConversationActivity | null {
  let latest: MutableRun | null = null
  for (const run of runs.values()) if (!latest || run.lastSequence > latest.lastSequence) latest = run
  if (!latest || !isActiveRunStatus(latest.status)) return null
  const pendingKind = [...latest.pending.values()].at(-1)
  const label: ConversationActivity['label'] =
    latest.status !== 'awaitingInput'
      ? latest.lastOutput === 'reasoning'
        ? 'thinking'
        : 'working'
      : pendingKind === 'approval'
        ? 'awaitingApproval'
        : 'awaitingAnswer'
  return {
    runId: latest.runId,
    generation: latest.generation,
    label,
    since: latest.startedAt ?? latest.observedAt,
  }
}

/** Project ordered durable records into user messages, assistant turns and the live Run activity. */
export function projectConversationView(
  items: readonly WorkspaceConversationPageItem[],
  hydratedEvents: ReadonlyMap<number, WorkspaceExecutionEvent> = new Map(),
  sessionIdsByRunId: ReadonlyMap<string, string | null> = new Map(),
  runContextsByRunId: ReadonlyMap<string, WorkspaceRunContext> = new Map(),
): ConversationProjection {
  const ordered = [...items].sort((a, b) => a.event.sequence - b.event.sequence)
  const entries: Array<ConversationUserMessage | ConversationStatusNotice | MutableAssistantTurn> = []
  const users = new Map<string, ConversationUserMessage>()
  const wakes = new Set<string>()
  const activeNativeTurns = new Map<string, string>()
  const toolStates = new Map<string, Extract<ConversationTurnBlock, { readonly kind: 'tool' }>>()
  const requestBlocks: RequestBlockIndex = new Map()
  const runs = new Map<string, MutableRun>()
  const lastTurn = { current: null as MutableAssistantTurn | null }
  let previousNativeSessionId: string | null = null
  let previousConnectionId: string | undefined
  const handoffTargetRunIds = new Set<string>(
    ordered.flatMap(({ event }) => {
      if (event.kind !== 'contextHandoff') return []
      const decoded = decodeUnknownOptionConversationHandoffData(event.data)
      return Option.isSome(decoded) ? [event.runId] : []
    }),
  )

  for (const item of ordered) {
    const { event } = item
    if (event.kind === 'contextHandoff') {
      const decoded = decodeUnknownOptionConversationHandoffData(event.data)
      if (Option.isSome(decoded)) {
        entries.push({
          kind: 'status',
          notice: 'contextHandoff',
          handoff: decoded.value,
          id: `context-handoff:${event.sequence}`,
          sequence: event.sequence,
          event,
        })
      }
      continue
    }
    if (event.kind === 'runQueued') {
      const sessionId = sessionIdsByRunId.get(event.runId)
      const context = runContextsByRunId.get(event.runId)
      if (
        sessionId &&
        previousNativeSessionId &&
        sessionId !== previousNativeSessionId &&
        !handoffTargetRunIds.has(event.runId)
      ) {
        entries.push({
          kind: 'status',
          notice: 'newSession',
          ...(previousConnectionId ? { fromConnectionId: previousConnectionId } : {}),
          ...(context?.connectionId ? { toConnectionId: context.connectionId } : {}),
          id: `new-session:${event.sequence}`,
          sequence: event.sequence,
          event,
        })
      }
      if (sessionId) previousNativeSessionId = sessionId
      if (context?.connectionId) previousConnectionId = context.connectionId
    }
    if (event.kind === 'steerRecorded') {
      // A chat message steered into a running turn shows where the agent received it, as that chat's message.
      const steered = decodeUnknownOptionChatSteerData(event.data)
      const id = Option.isSome(steered) ? `steer:${steered.value.commandId}` : undefined
      if (Option.isSome(steered) && id && !users.has(id)) {
        const user: ConversationUserMessage = {
          kind: 'user',
          id: `message:${id}`,
          sequence: event.sequence,
          message: {
            id,
            content: steered.value.message,
            createdAt: event.occurredAt,
            origin: 'chat',
            chatSender: steered.value.chatSender,
          },
        }
        users.set(id, user)
        entries.push(user)
        lastTurn.current = null
      }
      if (Option.isSome(steered)) continue
    }
    const message = item.userMessage
    if (message?.origin === 'delegation' && message.delegation?.childTaskId !== event.taskId) {
      const wake = message
      if (!wakes.has(wake.id)) {
        wakes.add(wake.id)
        entries.push({
          kind: 'status',
          notice: 'delegationWake',
          delegation: wake.delegation,
          id: `delegation-wake:${wake.id}`,
          sequence: event.sequence,
          event,
        })
        lastTurn.current = null
      }
    } else if (message && !users.has(message.id)) {
      const user: ConversationUserMessage = {
        kind: 'user',
        id: `message:${message.id}`,
        sequence: event.sequence,
        message,
      }
      users.set(message.id, user)
      entries.push(user)
      lastTurn.current = null
    }

    if (isConversationStatusEvent(event)) {
      observeRun(runs, event, null)
      entries.push({ kind: 'status', id: `status:${event.sequence}`, sequence: event.sequence, event })
      continue
    }
    if (event.kind !== 'driverEvent') continue
    const hydratedEvent = hydratedEvents.get(event.sequence)
    const driver = decodeConversationEvent(hydratedEvent ?? event)
    observeRun(runs, event, driver)
    if (
      driver?.kind === 'sessionMetadataUpdated' ||
      (driver?.kind === 'nativeNotice' && driver.message === 'ACP reported updated session information.')
    ) {
      continue
    }
    if (!driver && !event.payloadTruncated) continue
    const runGeneration = runKeyFor(event)
    if (driver && 'nativeTurnId' in driver && driver.nativeTurnId)
      activeNativeTurns.set(runGeneration, driver.nativeTurnId)
    const nativeTurnId =
      (driver && 'nativeTurnId' in driver ? driver.nativeTurnId : undefined) ??
      activeNativeTurns.get(runGeneration) ??
      null
    const identityKey = `${event.runId}:${event.generation}:${nativeTurnId ?? 'unidentified'}`
    if (
      nativeTurnId &&
      lastTurn.current?.runKey === runGeneration &&
      lastTurn.current.nativeTurnId === null &&
      !lastTurn.current.terminal
    ) {
      lastTurn.current.nativeTurnId = nativeTurnId
      lastTurn.current.identityKey = identityKey
    }
    let turn: MutableAssistantTurn | null = lastTurn.current?.identityKey === identityKey ? lastTurn.current : null
    if (!turn) {
      turn = {
        kind: 'assistant',
        id: `turn:${event.runId}:${event.generation}:${event.sequence}`,
        identityKey,
        runKey: runGeneration,
        runId: event.runId,
        generation: event.generation,
        nativeTurnId,
        sequence: event.sequence,
        occurredAt: event.occurredAt,
        blocks: [],
        audit: [],
        terminal: false,
      }
      entries.push(turn)
      lastTurn.current = turn
    }
    if (driver) {
      appendTurnBlock(turn.blocks, driver, event.sequence, toolStates, identityKey, requestBlocks, runGeneration)
    } else {
      turn.blocks.push({
        kind: 'unavailable',
        sequence: event.sequence,
        reference: eventPayloadReference(event),
      })
    }
    turn.audit.push(event)
    if (
      driver &&
      (driver.kind === 'turnCompleted' || driver.kind === 'turnInterrupted' || driver.kind === 'turnFailed')
    )
      turn.terminal = true
  }

  const activeTurn = lastTurn.current
  const activeRun = activeTurn ? runs.get(activeTurn.runKey) : undefined
  let activeReasoningBlock: ConversationTurnBlock | undefined
  if (
    activeTurn &&
    activeRun?.status === 'active' &&
    activeRun.pending.size === 0 &&
    activeRun.lastOutput === 'reasoning'
  ) {
    for (let index = activeTurn.blocks.length - 1; index >= 0; index -= 1) {
      const block = activeTurn.blocks[index]
      if (block?.kind === 'thinking') {
        activeReasoningBlock = block
        break
      }
    }
  }

  const projected = entries.map((entry): ConversationEntry => {
    if (entry.kind !== 'assistant') return entry
    const run = runs.get(entry.runKey)
    return {
      kind: entry.kind,
      id: entry.id,
      runId: entry.runId,
      generation: entry.generation,
      nativeTurnId: entry.nativeTurnId,
      sequence: entry.sequence,
      occurredAt: entry.occurredAt,
      run: run
        ? snapshotRun(run)
        : {
            runId: entry.runId,
            generation: entry.generation,
            status: 'active',
            startedAt: null,
            observedAt: entry.occurredAt,
            settledAt: null,
            pendingRequestKind: null,
            lastOutput: null,
          },
      blocks: entry.blocks.map(block => {
        if (
          block.kind === 'tool' &&
          block.status === 'running' &&
          (entry.terminal || (run && terminalRunStatuses.has(run.status)))
        )
          return { ...block, status: 'unknown' }
        return block === activeReasoningBlock && block.kind === 'thinking' ? { ...block, streaming: true } : block
      }),
      audit: [...entry.audit],
    }
  })
  return { entries: projected, activity: activityFor(runs) }
}

/** Entries only, for callers that do not render the live activity. */
export function projectConversation(
  items: readonly WorkspaceConversationPageItem[],
  hydratedEvents: ReadonlyMap<number, WorkspaceExecutionEvent> = new Map(),
): ConversationEntry[] {
  return projectConversationView(items, hydratedEvents).entries
}

function isConversationStatusEvent(event: WorkspaceExecutionEvent): boolean {
  return (
    event.kind === 'runQueued' ||
    event.kind === 'dispatchClaimed' ||
    event.kind === 'runStarted' ||
    event.kind === 'runFailed' ||
    event.kind === 'runUncertain' ||
    event.kind === 'runRecoveryRequired' ||
    event.kind === 'runInterruptRequested'
  )
}

/** Where each request's block lives, so its resolution updates the row in place, even across turns. */
type RequestBlockIndex = Map<string, { readonly blocks: ConversationTurnBlock[]; readonly index: number }>

function appendTurnBlock(
  blocks: ConversationTurnBlock[],
  event: AgentDriverEvent,
  sequence: number,
  toolStates: Map<string, Extract<ConversationTurnBlock, { readonly kind: 'tool' }>>,
  identityKey: string,
  requestBlocks: RequestBlockIndex,
  runKey: string,
): void {
  const previous = blocks.at(-1)
  if (event.kind === 'textDelta' || event.kind === 'reasoningDelta') {
    const kind = event.kind === 'textDelta' ? 'text' : 'thinking'
    if (previous?.kind === kind && previous.itemId === (event.itemId ?? null)) {
      blocks[blocks.length - 1] = { ...previous, text: previous.text + event.text }
      return
    }
    const itemId = event.itemId ?? null
    if (kind === 'thinking') {
      blocks.push({ kind, text: event.text, itemId, sequence, streaming: false })
    } else {
      blocks.push({ kind, text: event.text, itemId, sequence })
    }
    return
  }
  if (event.kind === 'toolStarted' || event.kind === 'toolUpdated' || event.kind === 'toolCompleted') {
    const localPrior = blocks.find(
      (block): block is Extract<ConversationTurnBlock, { readonly kind: 'tool' }> =>
        block.kind === 'tool' && block.toolCallId === event.toolCallId,
    )
    const prior = localPrior ?? toolStates.get(`${identityKey}:${event.toolCallId}`)
    const index = localPrior ? blocks.indexOf(localPrior) : -1
    const continued = localPrior?.continued ?? (!localPrior && prior !== undefined)
    let output = prior?.output ?? null
    let input = event.input ?? prior?.input ?? null
    if (event.kind !== 'toolStarted' && event.output !== undefined) {
      output = event.output
      if (event.kind === 'toolUpdated' && event.append) output = `${prior?.output ?? ''}${event.output}`
    }
    if (event.kind === 'toolUpdated' && event.append && event.input !== undefined)
      input = `${prior?.input ?? ''}${event.input}`
    let status = prior?.status ?? 'unknown'
    if (event.kind === 'toolStarted') status = 'running'
    if (event.kind === 'toolCompleted') status = event.error ? 'failed' : 'completed'
    const tool: ConversationTurnBlock & { readonly kind: 'tool' } = {
      ...prior,
      ...decodeUnknownSyncAgentToolMetadata(event),
      kind: 'tool',
      toolCallId: event.toolCallId,
      name: event.name ?? prior?.name ?? 'Tool',
      input,
      output,
      error: event.kind === 'toolCompleted' ? (event.error ?? null) : (prior?.error ?? null),
      status,
      continued,
      sequence: localPrior?.sequence ?? sequence,
    }
    if (index < 0) blocks.push(tool)
    else blocks[index] = tool
    toolStates.set(`${identityKey}:${event.toolCallId}`, tool)
    return
  }
  if (event.kind === 'requestPending') {
    const key = `${runKey}:${event.request.requestId}`
    if (requestBlocks.has(key)) return
    requestBlocks.set(key, { blocks, index: blocks.length })
    blocks.push({
      kind: 'request',
      requestId: event.request.requestId,
      requestKind: event.request.kind,
      prompt: event.request.prompt,
      outcome: 'pending',
      request: event.request,
      sequence,
    })
    return
  }
  if (event.kind === 'requestResolved') {
    const key = `${runKey}:${event.requestId}`
    const located = requestBlocks.get(key)
    const prior = located?.blocks[located.index]
    if (located && prior?.kind === 'request') {
      located.blocks[located.index] = { ...prior, outcome: requestOutcome(event.decision), decision: event.decision }
      return
    }
    requestBlocks.set(key, { blocks, index: blocks.length })
    blocks.push({
      kind: 'request',
      requestId: event.requestId,
      requestKind: null,
      prompt: null,
      outcome: requestOutcome(event.decision),
      decision: event.decision,
      sequence,
    })
    return
  }
  if (event.kind === 'nativeNotice' || event.kind === 'turnFailed') {
    blocks.push({ kind: 'notice', event, sequence })
  }
  if (event.kind === 'planUpdated') {
    const priorIndex = blocks.findIndex(block => block.kind === 'plan' && block.itemId === (event.itemId ?? null))
    const prior = blocks[priorIndex]
    const plan: ConversationTurnBlock = {
      kind: 'plan',
      entries: event.entries,
      explanation: event.explanation ?? null,
      itemId: event.itemId ?? null,
      sequence: prior?.sequence ?? sequence,
    }
    if (priorIndex >= 0) blocks[priorIndex] = plan
    else blocks.push(plan)
  }
  if (event.kind === 'media') {
    const priorIndex = event.itemId
      ? blocks.findIndex(block => block.kind === 'media' && block.itemId === event.itemId)
      : -1
    const prior = blocks[priorIndex]
    const media: ConversationTurnBlock = {
      kind: 'media',
      itemId: event.itemId ?? null,
      mediaType: event.mediaType,
      url: event.url,
      alt: event.alt ?? 'Agent attachment',
      sequence: prior?.sequence ?? sequence,
    }
    if (priorIndex >= 0) blocks[priorIndex] = media
    else blocks.push(media)
  }
}

/** Start live tail catch-up independently of whether older history remains. */
export function conversationCatchupRequest(
  conversationId: ConversationId,
  historyWatermark: number,
  liveWatermark: number,
  requestInFlight: boolean,
  limit: number,
): WorkspaceRequest<'workspace:readConversationPage'> | null {
  if (requestInFlight || liveWatermark <= historyWatermark) return null
  return {
    conversationId,
    afterSequence: historyWatermark,
    throughSequence: liveWatermark,
    limit,
  }
}

export function decodeConversationEvent(event: WorkspaceExecutionEvent): AgentDriverEvent | null {
  if (event.payloadTruncated) return null
  const data = decodeUnknownOptionStructEventAgentDriverEvent(event.data)
  return Option.isSome(data) ? data.value.event : null
}

export function decodeConversationPayload(
  reference: WorkspacePayloadReference,
  json: string,
): WorkspaceConversationPageItem['event'] | WorkspaceConversationPageItem['userMessage'] | null {
  let value: unknown
  try {
    value = JSON.parse(json)
  } catch {
    return null
  }
  if (reference.kind === 'event') {
    const decoded = decodeUnknownOptionWorkspaceExecutionEvent(value)
    return Option.isSome(decoded) && String(decoded.value.sequence) === reference.id ? decoded.value : null
  }
  if (reference.kind === 'message') {
    const decoded = decodeUnknownOptionWorkspaceConversationMessage(value)
    return Option.isSome(decoded) && decoded.value.id === reference.id ? decoded.value : null
  }
  return null
}

export function eventPayloadReference(event: WorkspaceExecutionEvent): WorkspacePayloadReference | null {
  return event.payloadTruncated && event.payloadRef?.kind === 'event' ? event.payloadRef : null
}

export function messagePayloadReference(message: NonNullable<WorkspaceConversationPageItem['userMessage']>) {
  return message.payloadTruncated && message.payloadRef?.kind === 'message' ? message.payloadRef : null
}

export function eventSummary(event: WorkspaceExecutionEvent): string {
  switch (event.kind) {
    case 'runQueued':
      return 'Run queued'
    case 'dispatchClaimed':
      return 'Starting agent'
    case 'runStarted':
      return 'Run started'
    case 'runUncertain':
      return 'Delivery status uncertain'
    case 'runRecoveryRequired':
      return 'Recovery required'
    case 'runFailed':
      return 'Run failed'
    case 'runInterruptRequested':
      return 'Interruption requested'
    case 'requestResponseRecorded':
      return 'Response recorded'
    case 'requestResponseSettled':
      return 'Response delivery updated'
    case 'steerRecorded':
      return 'Follow-up recorded'
    case 'steerSettled':
      return 'Follow-up delivery updated'
    case 'driverEvent':
      return 'Agent activity'
    case 'contextHandoff':
    case 'sideChatBringBack':
      return 'Run activity'
  }
}

export function driverEventSummary(event: AgentDriverEvent): string {
  switch (event.kind) {
    case 'capabilitiesUpdated':
      return 'Agent controls updated'
    case 'turnStarted':
      return 'Turn started'
    case 'turnCompleted':
      return 'Turn completed'
    case 'turnInterrupted':
      return 'Turn interrupted'
    case 'turnFailed':
      return 'Turn failed'
    case 'textDelta':
      return 'Assistant'
    case 'reasoningDelta':
      return 'Reasoning'
    case 'toolStarted':
      return `Tool started: ${event.name}`
    case 'toolUpdated':
      return 'Tool output'
    case 'toolCompleted':
      return event.error ? 'Tool failed' : 'Tool completed'
    case 'planUpdated':
      return 'Plan updated'
    case 'media':
      return 'Agent attachment'
    case 'requestPending':
      return event.request.kind === 'approval' ? 'Approval requested' : 'Question requested'
    case 'requestResolved':
      return 'Request resolved'
    case 'usageReported':
      return 'Usage reported'
    case 'nativeNotice':
      return 'Agent notice'
    case 'goalUpdated':
    case 'goalTurnStarted':
    case 'goalTurnCompleted':
    case 'sessionMetadataUpdated':
      return 'Agent activity'
  }
}

export function canonicalPayload(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(canonicalPayload).join(',')}]`
  if (typeof value === 'object' && value !== null) {
    return `{${Object.entries(value)
      .sort(([a], [b]) => a.localeCompare(b))
      .map(([key, child]) => `${JSON.stringify(key)}:${canonicalPayload(child)}`)
      .join(',')}}`
  }
  return JSON.stringify(value)
}
