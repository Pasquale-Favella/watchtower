import { DEFAULT_AGENT_ACCESS_MODE } from '@watchtower/shared/schemas/execution'
import type { AgentRunId } from '@watchtower/shared/schemas/workspace'
import type { BeginRunCommand, QueuedFollowUpHead } from '@watchtower/shared/schemas/workspace-store'

/** A Run in one of these states still owns its Conversation, so the queued head behind it waits. */
export const isActiveQueueRun = (status: string): boolean =>
  status === 'queued' ||
  status === 'starting' ||
  status === 'running' ||
  status === 'awaitingInput' ||
  status === 'interruptRequested'

/** What the follow-up pump does with a Conversation's queued head, from the status of the Conversation's latest Run. */
export type QueuedHeadDisposition =
  /** No Run yet: the first one is still being started (its folder can be claimed after the enqueue), so wait for it. */
  | 'awaitFirstRun'
  /** A Run still owns the Conversation. */
  | 'wait'
  /** The last Run did not complete: the queue waits for the user (ADR 0044). */
  | 'hold'
  | 'promote'

export const queuedHeadDisposition = (runStatus: string | null | undefined): QueuedHeadDisposition =>
  !runStatus ? 'awaitFirstRun' : isActiveQueueRun(runStatus) ? 'wait' : runStatus === 'completed' ? 'promote' : 'hold'

/**
 * The command that promotes a queued head, or null when the head cannot be promoted as it stands and must be held. The
 * head resumes the previous native session only when it targets the same checkout, driver and connection.
 */
export const commandForQueuedHead = (head: QueuedFollowUpHead): BeginRunCommand | null => {
  const context = head.context
  if (!context) return null
  const driverId = head.driverId ?? context.driverId
  const connectionId = head.connectionId ?? context.connectionId
  const checkoutId = head.checkoutId ?? context.checkoutId
  const sameSession =
    checkoutId === context.checkoutId && driverId === context.driverId && connectionId === context.connectionId
  if (head.nativeSessionId && head.nativeSessionId !== context.nativeSessionId) return null
  const nativeSessionId =
    sameSession &&
    (context.sessionStatus === 'active' || context.sessionStatus === 'suspended') &&
    (head.nativeSessionId === undefined ||
      head.nativeSessionId === null ||
      head.nativeSessionId === context.nativeSessionId)
      ? context.nativeSessionId
      : null
  return {
    commandId: `promote:${head.commandId}`,
    issuedAt: head.issuedAt,
    runId: `queued-run:${head.commandId}` as AgentRunId,
    taskId: head.taskId,
    conversationId: head.conversationId,
    checkoutId,
    provisionalAgentSessionId: `queued-session:${head.commandId}`,
    generation: nativeSessionId ? (head.generation ?? context.generation) : 1,
    driverId,
    connectionId,
    prompt: head.prompt,
    attachments: head.attachments ?? [],
    modelId: head.modelId,
    modeId: head.modeId,
    configValues: head.configValues,
    accessMode: head.accessMode ?? DEFAULT_AGENT_ACCESS_MODE,
    nativeSessionId,
    retryOfRunId: null,
  }
}
