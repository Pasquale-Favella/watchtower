import { DEFAULT_AGENT_ACCESS_MODE } from '@watchtower/shared/schemas/execution'
import type { AgentRunId } from '@watchtower/shared/schemas/workspace'
import type { BeginRunCommand, QueuedFollowUpHead } from '@watchtower/shared/schemas/workspace-store'

export const isActiveQueueRun = (status: string): boolean =>
  status === 'queued' ||
  status === 'starting' ||
  status === 'running' ||
  status === 'awaitingInput' ||
  status === 'interruptRequested'

export type QueuedHeadDisposition =
  /** The first Run is still being started: its folder can be claimed after the enqueue. */
  | 'awaitFirstRun'
  | 'wait'
  /** The last Run did not complete: the queue waits for the user (ADR 0044), or for Director (ADR 0062). */
  | 'hold'
  | 'promote'

export const queuedHeadDisposition = (
  runStatus: string | null | undefined,
  origin?: QueuedFollowUpHead['origin'],
): QueuedHeadDisposition => {
  if (!runStatus) return 'awaitFirstRun'
  if (isActiveQueueRun(runStatus)) return 'wait'
  if (runStatus === 'completed' || (runStatus === 'failed' && origin === 'director')) return 'promote'
  return 'hold'
}

/**
 * Null when the head must be held. It resumes the native session only on the same checkout, driver and connection. A
 * chat message or a delegation wake names no agent choice, so it keeps the one the Conversation last ran with.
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
  const inheritsChoice =
    head.modelId === undefined &&
    head.modeId === undefined &&
    head.configValues === undefined &&
    driverId === context.driverId &&
    connectionId === context.connectionId
  const { modelId, modeId, configValues } = inheritsChoice ? context : head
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
    modelId,
    modeId,
    configValues,
    accessMode: head.accessMode ?? DEFAULT_AGENT_ACCESS_MODE,
    nativeSessionId,
    retryOfRunId: null,
  }
}
