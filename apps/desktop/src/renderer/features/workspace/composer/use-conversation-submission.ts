import type { ConversationId } from '@watchtower/shared/schemas/workspace'
import { type RefObject, useState } from 'react'

import { useEnqueueFollowUp, useStartRun, useSteerRun } from '../hooks.js'
import type { WorkspaceCommandInput, WorkspaceRequest } from '../lib.js'
import { canClearCapturedDraft } from '../pending-start/pending-start-state.js'
import type { usePendingStart } from '../pending-start/use-pending-start.js'
import { reviewCommentsIncludedInPrompt } from '../review/review-comments.js'
import type { useReviewComments } from '../review/use-review-comments.js'
import { errorMessage } from './composer-errors.js'
import type { PromptAttachments } from './composer-types.js'

/** One message the composer sends: a new Run, a queued follow-up, or steering of the active Run. */
export type ComposerIntent =
  | {
      readonly kind: 'start'
      readonly command: WorkspaceRequest<'workspace:startRun'>
      readonly prompt: string
      readonly draftValue: string
    }
  | {
      readonly kind: 'enqueue'
      readonly command: WorkspaceCommandInput<'workspace:enqueueFollowUp'>
      readonly prompt: string
      readonly draftValue: string
    }
  | {
      readonly kind: 'steer'
      readonly command: WorkspaceCommandInput<'workspace:steer'>
      readonly prompt: string
      readonly draftValue: string
    }

interface ConversationSubmissionInput {
  readonly conversationId: ConversationId
  readonly draftRef: RefObject<string>
  readonly setDraft: (value: string) => void
  readonly attachments: PromptAttachments
  readonly reviewComments: ReturnType<typeof useReviewComments>
  readonly pendingStarts: ReturnType<typeof usePendingStart>
}

/**
 * Sends the composer's intents. The intent in flight is kept (`intent`) until it is confirmed, so a failed queue or
 * steer can be retried with the same command id; a start is saved as a pending start first and owned by it after.
 */
export function useConversationSubmission({
  conversationId,
  draftRef,
  setDraft,
  attachments,
  reviewComments,
  pendingStarts,
}: ConversationSubmissionInput) {
  const [intent, setIntent] = useState<ComposerIntent | null>(null)
  const [error, setError] = useState<string | null>(null)
  const startRun = useStartRun()
  const enqueue = useEnqueueFollowUp()
  const steerRun = useSteerRun()

  function execute(next: ComposerIntent): Promise<unknown> {
    if (next.kind === 'start') return startRun.execute(next.command)
    if (next.kind === 'enqueue') return enqueue.execute(next.command)
    return steerRun.execute(next.command)
  }

  function send(next: ComposerIntent): Promise<void> {
    setError(null)
    setIntent(next)
    const capturedComments = reviewCommentsIncludedInPrompt(next.prompt, reviewComments.items)
    if (next.kind === 'start') {
      const captured = pendingStarts.capture({ conversationId, command: next.command, rawDraft: next.draftValue })
      if (captured.error || captured.records[conversationId]?.command.commandId !== next.command.commandId) {
        setError(captured.error ?? 'The Run intent could not be saved. It was not started.')
        setIntent(null)
        return Promise.resolve()
      }
      if (canClearCapturedDraft(draftRef.current, next.draftValue)) {
        draftRef.current = ''
        setDraft('')
      }
    }
    return execute(next)
      .then(() => {
        if (canClearCapturedDraft(draftRef.current, next.draftValue)) setDraft('')
        attachments.clearCaptured(next.command.attachments ?? [])
        reviewComments.clearCaptured(capturedComments)
        setIntent(null)
      })
      .catch((cause: unknown) => {
        // A start's outcome is shown by its pending start, which the Conversation reconciles.
        if (next.kind === 'start') {
          setIntent(null)
          return
        }
        setError(errorMessage(cause, 'The command could not be confirmed. The same command can be retried safely.'))
      })
  }

  /** Resends the failed intent with its original command id. */
  function retry(): void {
    if (intent) void send(intent)
  }

  return {
    intent,
    error,
    setError,
    send,
    retry,
    startRun,
    steerPending: steerRun.pending,
  }
}
