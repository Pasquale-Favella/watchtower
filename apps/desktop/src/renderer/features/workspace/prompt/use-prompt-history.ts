import { useAtomValue } from '@effect/atom-react'
import type { ConversationId, TaskId } from '@watchtower/shared/schemas/workspace'

import { remoteOf } from '@/renderer/platform/hooks/use-remote-query.js'

import { useWorkspaceSubscription } from '../hooks.js'
import { promptHistoryAtom, promptHistoryKey } from './prompt-context-atoms.js'

/** Loads only the current Conversation's recent user messages; it rereads when a new Run is queued there. */
export function usePromptHistory(taskId: TaskId, conversationId: ConversationId) {
  // The reread follows the window's event projection, which needs the workspace subscription running.
  useWorkspaceSubscription()
  return remoteOf(useAtomValue(promptHistoryAtom(promptHistoryKey(taskId, conversationId))))
}
