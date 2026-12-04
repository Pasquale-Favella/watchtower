import * as DateTime from 'effect/DateTime'
import * as Effect from 'effect/Effect'

import { captureConversationContext, handoffBudget } from '@/core/application/execution/conversation-context.js'
import { classifyConversationTransition } from '@/core/application/execution/conversation-transition.js'
import { ExecutionServiceError } from '@/core/application/execution/execution-service-error.js'
import type { HarnessConnectionResolver } from '@/core/ports/harness-connections.js'
import type { WorkspaceStore } from '@/core/ports/workspace-store.js'
import { DEFAULT_AGENT_ACCESS_MODE } from '@/shared/schemas/execution.js'
import type { DispatchClaim } from '@/shared/schemas/workspace-store.js'

const timestamp = Effect.map(DateTime.now, DateTime.formatIso)

export interface ConversationHandoffDependencies {
  readonly store: WorkspaceStore['Service']
  readonly connections: HarnessConnectionResolver['Service']
  readonly modelContextWindowTokens?: ((connectionId: string, modelId: string) => number | undefined) | undefined
}

export interface PreparedConversationPrompt {
  readonly prompt: string
  /** The claim resumes its native session with a different access mode than the Run before it. */
  readonly nativeAccessChanged: boolean
}

/**
 * Compares the claim with the Conversation's previous Run. When the Run cannot resume that native session, the earlier
 * conversation is captured within the target model's budget, recorded as a handoff and put before the prompt.
 */
export const prepareConversationPrompt = Effect.fnUntraced(function* (
  { store, connections, modelContextWindowTokens }: ConversationHandoffDependencies,
  claim: DispatchClaim,
  requestPrompt: string,
): Effect.fn.Return<PreparedConversationPrompt, ExecutionServiceError> {
  let prompt = requestPrompt
  const snapshot = yield* store.readTaskSnapshot(claim.taskId, 500).pipe(
    Effect.mapError(
      error =>
        new ExecutionServiceError({
          reason: 'background-failure',
          message: 'Conversation context handoff could not be prepared.',
          cause: error,
        }),
    ),
  )
  const contexts = new Map((snapshot.runContexts ?? []).map(context => [context.runId, context]))
  const sourceRun = snapshot.runs
    .filter(run => run.id !== claim.runId)
    .filter(run => run.sessionId != null)
    .filter(run => contexts.get(run.id)?.conversationId === claim.conversationId)
    .sort((left, right) => right.submittedAt.localeCompare(left.submittedAt))[0]
  const sourceContext = sourceRun ? contexts.get(sourceRun.id) : undefined
  const transition = classifyConversationTransition({
    source: sourceContext
      ? {
          connectionId: sourceContext.connectionId,
          modelId: sourceContext.modelId,
          accessMode: sourceContext.accessMode,
        }
      : null,
    target: {
      connectionId: claim.connectionId,
      modelId: claim.modelId,
      accessMode: claim.accessMode ?? DEFAULT_AGENT_ACCESS_MODE,
    },
    resumesNativeSession: !!claim.nativeSessionId,
  })
  const nativeAccessChanged =
    transition.kind === 'native-session' && sourceContext !== undefined && transition.accessChanged
  if (sourceRun && sourceContext && transition.kind === 'handoff') {
    const sourceAvailable = yield* connections.resolve(sourceContext.connectionId, sourceContext.driverId).pipe(
      Effect.as(true),
      Effect.catch(() => Effect.succeed(false)),
    )
    const contextWindowTokens = claim.modelId
      ? modelContextWindowTokens?.(claim.connectionId, claim.modelId)
      : undefined
    const budget = handoffBudget(contextWindowTokens)
    const handoff = yield* captureConversationContext(store, claim.conversationId, claim.runId, budget.chars).pipe(
      Effect.mapError(
        error =>
          new ExecutionServiceError({
            reason: 'background-failure',
            message: 'Conversation context handoff could not be prepared.',
            cause: error,
          }),
      ),
    )
    if (handoff.context.trim()) {
      yield* store
        .recordConversationHandoff(claim.runId, {
          ownerEpoch: claim.ownerEpoch,
          occurredAt: yield* timestamp,
          handoff: {
            sourceRunId: sourceRun.id,
            sourceConnectionId: sourceContext.connectionId,
            sourceConnectionStatus: sourceAvailable ? 'available' : 'unavailable',
            ...(sourceContext.modelId !== undefined ? { sourceModelId: sourceContext.modelId } : {}),
            targetConnectionId: claim.connectionId,
            ...(claim.modelId !== undefined ? { targetModelId: claim.modelId } : {}),
            highWatermark: handoff.highWatermark,
            truncated: handoff.truncated,
            budgetChars: budget.chars,
            budgetSource: budget.source,
          },
        })
        .pipe(
          Effect.mapError(
            error =>
              new ExecutionServiceError({
                reason: 'background-failure',
                message: 'Conversation context handoff could not be recorded.',
                cause: error,
              }),
          ),
        )
      prompt = [
        'Conversation context handoff from earlier messages. Continue the discussion using this snapshot as context.',
        handoff.context,
        handoff.truncated ? '[Earlier conversation context was truncated.]' : '',
        '---',
        `Current request: ${prompt}`,
      ]
        .filter(Boolean)
        .join('\n\n')
    }
  }
  return { prompt, nativeAccessChanged }
})
