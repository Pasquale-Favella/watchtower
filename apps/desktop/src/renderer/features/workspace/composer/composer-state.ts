import type { Hotkey } from '@tanstack/react-hotkeys'
import { withoutReplyLinks } from '@watchtower/shared/reply-links'
import type { AgentRun } from '@watchtower/shared/schemas/execution'
import type { Platform } from '@watchtower/shared/schemas/renderer'
import type { ConversationId, TaskId, WorkspaceCheckoutId } from '@watchtower/shared/schemas/workspace'
import type { WorkspaceNativeAgentSession, WorkspaceRunContext } from '@watchtower/shared/schemas/workspace-store'

import { displayShortcutText } from '@/renderer/platform/shortcuts.js'

import type { WorkspaceComposerPreference } from '../drafts/draft-machine.js'

export function pausedFollowUpHead<T extends { readonly held?: boolean | undefined }>(
  items: readonly T[],
): T | undefined {
  const head = items[0]
  return head?.held ? head : undefined
}

export function shouldSubmitComposerKey(input: {
  readonly key: string
  readonly shiftKey: boolean
  readonly isComposing: boolean
  /** An on-screen keyboard has no Shift+Enter, so there Enter is a new line and the button sends. */
  readonly touchOnly?: boolean
}): boolean {
  return input.key === 'Enter' && !input.shiftKey && !input.isComposing && !input.touchOnly
}

export type ComposerDispatch = 'send' | 'queue' | 'steer'

/** While a Run is active a prompt queues; the alternate modifier steers when the agent supports it. */
export function resolveComposerDispatch(input: {
  readonly busy: boolean
  readonly canSteer: boolean
  readonly alternate: boolean
}): ComposerDispatch {
  if (!input.busy) return 'send'
  return input.alternate && input.canSteer ? 'steer' : 'queue'
}

/** Stop takes the primary slot while a Run is active and there is nothing to send. */
export function isStopPrimary(input: {
  readonly busy: boolean
  readonly canStop: boolean
  readonly hasContent: boolean
}): boolean {
  return input.busy && input.canStop && !input.hasContent
}

/** Stays closed until the queue read and pending submissions are known. */
export function canOpenAgentPicker(input: {
  readonly queueExhaustive: boolean
  readonly pendingStart: boolean
  readonly submissionPending: boolean
  readonly handoffPendingRun: boolean
}): boolean {
  return input.queueExhaustive && !input.pendingStart && !input.submissionPending && !input.handoffPendingRun
}

/** Changing connections starts a new native session, so do not switch during a Run or queued delivery. */
export function canSwitchAgentConnection(input: {
  readonly busy: boolean
  readonly queueExhaustive: boolean
  readonly queuedCount: number
  readonly pendingStart: boolean
  readonly submissionPending: boolean
}): boolean {
  return (
    !input.busy && input.queueExhaustive && input.queuedCount === 0 && !input.pendingStart && !input.submissionPending
  )
}

/** No key stops a Run. */
const SUBMIT_HOTKEY: Hotkey = 'Enter'
const NEW_LINE_HOTKEY: Hotkey = 'Shift+Enter'
const STEER_HOTKEY: Hotkey = 'Mod+Enter'

export interface ComposerActionHintRow {
  readonly label: string
  readonly keys?: string
  /** A formatted pointer alternative, such as `Ctrl+click`. */
  readonly orClick?: string
  /** Shown below the label. */
  readonly detail?: string
  readonly muted?: boolean
}

export function composerActionHintRows(input: {
  readonly busy: boolean
  readonly canSteer: boolean
  readonly platform?: Platform
}): readonly ComposerActionHintRow[] {
  const keys = (hotkey: Hotkey) => displayShortcutText(hotkey, input.platform)
  if (!input.busy)
    return [
      { label: 'Send', keys: keys(SUBMIT_HOTKEY) },
      { label: 'New line', keys: keys(NEW_LINE_HOTKEY) },
    ]
  const queue: ComposerActionHintRow = {
    label: 'Queue follow-up',
    keys: keys(SUBMIT_HOTKEY),
    detail: 'Sent when the current turn ends',
  }
  return input.canSteer
    ? [
        queue,
        {
          label: 'Steer the running turn',
          keys: keys(STEER_HOTKEY),
          orClick: `${displayShortcutText('Mod', input.platform)}+click`,
        },
      ]
    : [queue, { label: "This agent doesn't support steering", muted: true }]
}

export type ComposerAwaiting = 'approval' | 'question' | null

/** Points at what the agent waits for, or how a follow-up will be delivered. */
export function composerPlaceholder(input: {
  readonly busy: boolean
  readonly awaiting: ComposerAwaiting
  readonly canSteer: boolean
  readonly hideFileMentions?: boolean
  readonly platform?: Platform
}): string | undefined {
  if (input.awaiting === 'question') return 'Answer the question above, or queue a follow-up'
  if (input.awaiting === 'approval') return 'Approve or decline the request above, or queue a follow-up'
  if (!input.busy) return undefined
  return input.canSteer
    ? `Queue a follow-up, or ${displayShortcutText(STEER_HOTKEY, input.platform)} to steer the running turn`
    : `Queue a follow-up. ${input.hideFileMentions ? '' : '@ files, '}/ commands, $ skills`
}

const activeRunStatuses = new Set<AgentRun['status']>([
  'queued',
  'starting',
  'running',
  'awaitingInput',
  'interruptRequested',
])

export function isRunActive(run: AgentRun): boolean {
  return activeRunStatuses.has(run.status)
}

export function currentConversationRuns(
  runs: readonly AgentRun[],
  contexts: readonly WorkspaceRunContext[],
  conversationId: ConversationId,
): AgentRun[] {
  const contextByRun = new Map(contexts.map(context => [context.runId, context]))
  return runs.filter(run => contextByRun.get(run.id)?.conversationId === conversationId)
}

/**
 * A "No project" chat starts from the scratch root but runs in its own folder, so the newest Run names where it works,
 * not the saved preference.
 */
export function latestConversationCheckoutId(
  runs: readonly AgentRun[],
  contexts: readonly WorkspaceRunContext[],
  conversationId: ConversationId | null | undefined,
): WorkspaceCheckoutId | undefined {
  return conversationId ? latestConversationRun(runs, contexts, conversationId)?.context.checkoutId : undefined
}

export function latestConversationRun(
  runs: readonly AgentRun[],
  contexts: readonly WorkspaceRunContext[],
  conversationId: ConversationId,
): { readonly run: AgentRun; readonly context: WorkspaceRunContext } | null {
  const contextByRun = new Map(
    contexts.filter(context => context.conversationId === conversationId).map(context => [context.runId, context]),
  )
  const run = runs
    .filter(candidate => contextByRun.has(candidate.id))
    .sort((left, right) => right.submittedAt.localeCompare(left.submittedAt) || right.id.localeCompare(left.id))[0]
  const context = run && contextByRun.get(run.id)
  return context ? { run, context } : null
}

export interface ConversationAgentChoice {
  readonly modelId: string
  readonly modeId: string
  readonly configValues: Readonly<Record<string, string>>
}

/**
 * The choice of the newest Run, or null when that Run used another connection. A chat an agent started saves no picker
 * choice, so this is how its composer shows what that agent chose.
 */
export function conversationAgentChoice(input: {
  readonly runs: readonly AgentRun[]
  readonly contexts: readonly WorkspaceRunContext[]
  readonly conversationId: ConversationId
  readonly connectionId: string
}): (ConversationAgentChoice & { readonly launched: boolean }) | null {
  const latest = latestConversationRun(input.runs, input.contexts, input.conversationId)
  if (latest?.context.connectionId !== input.connectionId) return null
  const { modelId, modeId, configValues } = latest.context
  return {
    modelId: modelId ?? '',
    modeId: modeId ?? '',
    configValues: configValues ?? {},
    launched: latest.run.status !== 'failed',
  }
}

/** A picked model comes with its own effort; until one is picked, a chat keeps what it last ran with. */
export function pickedOrLastChoice(
  picked: { readonly [Key in keyof ConversationAgentChoice]?: ConversationAgentChoice[Key] | undefined },
  last: ConversationAgentChoice | null,
): ConversationAgentChoice {
  const base = picked.modelId === undefined ? last : null
  return {
    modelId: picked.modelId ?? base?.modelId ?? '',
    modeId: picked.modeId ?? base?.modeId ?? '',
    configValues: picked.configValues ?? base?.configValues ?? {},
  }
}

export function sideChatAgentPreference(input: {
  readonly runs: readonly AgentRun[]
  readonly contexts: readonly WorkspaceRunContext[]
  readonly conversationId: ConversationId
  readonly preferences: WorkspaceComposerPreference | null
}): Partial<ConversationAgentChoice & { readonly connectionId: string }> {
  const { preferences } = input
  const connectionId =
    preferences?.connectionId ||
    latestConversationRun(input.runs, input.contexts, input.conversationId)?.context.connectionId
  if (!connectionId) return {}
  const last = conversationAgentChoice({ ...input, connectionId })
  if (preferences?.modelId === undefined && !last) return { connectionId }
  return { connectionId, ...pickedOrLastChoice(preferences ?? {}, last) }
}

/** Only the newest attempt counts: older uncertainty must not shadow a newer completed attempt. */
export function latestUnresolvedRun(runs: readonly AgentRun[]): AgentRun | null {
  const latest = [...runs].sort(
    (left, right) => right.submittedAt.localeCompare(left.submittedAt) || right.id.localeCompare(left.id),
  )[0]
  return latest && (latest.status === 'uncertain' || latest.status === 'recoveryRequired') ? latest : null
}

export function latestConversationSession(
  runs: readonly AgentRun[],
  sessions: readonly WorkspaceNativeAgentSession[],
  conversationId: ConversationId,
  checkoutId: WorkspaceCheckoutId | '',
  connectionId: string,
): WorkspaceNativeAgentSession | null {
  const byId = new Map(sessions.map(session => [session.id, session]))
  for (const run of [...runs].sort((a, b) => b.submittedAt.localeCompare(a.submittedAt))) {
    const session = run.sessionId ? byId.get(run.sessionId) : undefined
    if (
      session &&
      session.conversationId === conversationId &&
      session.checkoutId === checkoutId &&
      session.connectionId === connectionId &&
      (session.status === 'active' || session.status === 'suspended')
    )
      return session
  }
  return null
}

/** A started chat stays with its agent while that agent is still detected, and resumes its context. */
export function boundConversationSession(
  runs: readonly AgentRun[],
  sessions: readonly WorkspaceNativeAgentSession[],
  conversationId: ConversationId,
  checkoutId: WorkspaceCheckoutId | '',
  detectedConnectionIds: ReadonlySet<string>,
): WorkspaceNativeAgentSession | null {
  const byId = new Map(sessions.map(session => [session.id, session]))
  for (const run of [...runs].sort((a, b) => b.submittedAt.localeCompare(a.submittedAt))) {
    const session = run.sessionId ? byId.get(run.sessionId) : undefined
    if (!session || session.conversationId !== conversationId || session.checkoutId !== checkoutId) continue
    // Only the newest session counts: an ended one means the next message starts fresh.
    if (session.status !== 'active' && session.status !== 'suspended') return null
    return detectedConnectionIds.has(session.connectionId) ? session : null
  }
  return null
}

/** A different Harness Connection needs a new native session in the same Conversation. */
export function connectionHandoffTarget(
  continuation: WorkspaceNativeAgentSession | null,
  selectedConnectionId: string,
): WorkspaceNativeAgentSession | null {
  return continuation && selectedConnectionId && continuation.connectionId !== selectedConnectionId
    ? continuation
    : null
}
/** Null while it can, or while it is still being inspected. */
export function targetSelectionError(input: {
  readonly connectionId: string
  readonly detectedConnectionIds: ReadonlySet<string>
  readonly inspected: { readonly canSubmit: boolean } | null
}): string | null {
  if (!input.connectionId) return null
  if (!input.detectedConnectionIds.has(input.connectionId))
    return 'The selected agent is no longer available. Choose another agent to continue.'
  if (input.inspected && !input.inspected.canSubmit) return 'The selected agent cannot continue this chat.'
  return null
}

export interface ResumeSelection {
  readonly taskId: TaskId
  readonly conversationId: ConversationId
  readonly checkoutId: WorkspaceCheckoutId
  readonly driverId: string
  readonly connectionId: string
  readonly nativeSessionId: string
  readonly generation: number
}

export function validateResumeSelection(
  selection: ResumeSelection,
  sessions: readonly WorkspaceNativeAgentSession[],
  availableCheckoutIds: ReadonlySet<WorkspaceCheckoutId>,
): WorkspaceNativeAgentSession | null {
  if (!availableCheckoutIds.has(selection.checkoutId)) return null
  return (
    sessions.find(
      session =>
        session.taskId === selection.taskId &&
        session.conversationId === selection.conversationId &&
        session.checkoutId === selection.checkoutId &&
        session.driverId === selection.driverId &&
        session.connectionId === selection.connectionId &&
        session.nativeSessionId === selection.nativeSessionId &&
        session.generation === selection.generation &&
        (session.status === 'active' || session.status === 'suspended'),
    ) ?? null
  )
}

/** Replaces any earlier reply chip, so a message answers at most one response. */
export function withReplyReference(draft: string, replyToken: string): string {
  const rest = withoutReplyLinks(draft).replace(/^\s+/, '')
  return `${replyToken.trimEnd()} ${rest}`
}
