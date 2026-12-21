import { WorkspaceRpcError } from '@watchtower/shared/rpc/workspace'
import type { AgentRunId } from '@watchtower/shared/schemas/workspace'
import type { WorkspaceConversationPageItem } from '@watchtower/shared/schemas/workspace-store'
import * as Schema from 'effect/Schema'

import type { PendingStartRecord } from '../pending-start/pending-start-state.js'
import type { ConversationUserMessage } from './conversation-view.js'

const isWorkspaceRpcError = Schema.is(WorkspaceRpcError)

export interface ConversationSubmission {
  readonly record: PendingStartRecord
  readonly runId: AgentRunId | null
  readonly state: 'sending' | 'sent' | 'reconnecting' | 'failed'
  readonly error: string | null
}

/** Request errors can be corrected in the editor; transport failures keep the original command. */
export function isRejectedSubmission(error: unknown): boolean {
  return (
    isWorkspaceRpcError(error) &&
    [
      'invalid-request',
      'unsupported-access-mode',
      'not-found',
      'stale',
      'conflict',
      'checkout-busy',
      'conversation-in-use',
      'git-initialization-conflict',
    ].includes(error.code)
  )
}

export function submissionErrorMessage(error: unknown): string {
  if (isWorkspaceRpcError(error)) return error.message
  return 'The connection was interrupted while sending. Your message is saved.'
}

export function submissionEcho(
  submission: ConversationSubmission,
  items: readonly WorkspaceConversationPageItem[],
): WorkspaceConversationPageItem | undefined {
  return items.find(
    item =>
      item.userMessage &&
      (item.event.runId === submission.runId || item.event.data.commandId === submission.record.command.commandId),
  )
}

export function optimisticUserMessage(submission: ConversationSubmission): ConversationUserMessage {
  const { record } = submission
  const id = `pending:${record.command.commandId}`
  return {
    kind: 'user',
    id: `message:${id}`,
    sequence: 0,
    message: {
      id,
      content: record.rawDraft,
      attachments: record.command.attachments,
      createdAt: new Date(record.updatedAt).toISOString(),
    },
  }
}
