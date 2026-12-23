import { ChatMessageError } from '@watchtower/shared/schemas/chat-messages'
import {
  gitInitializationConflictMessages,
  WORKSPACE_DATABASE_DAMAGED,
  WorkspaceStoreError,
} from '@watchtower/shared/schemas/workspace-store'
import * as Effect from 'effect/Effect'

import type { ExecutionServiceError } from '../execution/execution-service-error.js'

type StartError = WorkspaceStoreError | ExecutionServiceError

interface Refusal {
  readonly reason: string
  /** False when a later attempt, by the agent or by the user, would be refused too. */
  readonly retryable: boolean
}

const retryable = (reason: string): Refusal => ({ reason, retryable: true })
const permanent = (reason: string): Refusal => ({ reason, retryable: false })

const STOPPING = retryable('Watchtower is stopping or restarting.')

const STORE_REFUSALS: Readonly<Record<WorkspaceStoreError['code'], Refusal>> = {
  'not-found': permanent('the chat or its folder no longer exists.'),
  'membership-conflict': permanent('the chat is archived or may not run in its folder.'),
  'command-conflict': permanent('this client request id was used with other input.'),
  'admission-conflict': retryable('another turn of the chat is still active.'),
  'stale-epoch': STOPPING,
  'stale-request': retryable('the chat changed while the run was starting.'),
  'invalid-transition': retryable('the chat changed while the run was starting.'),
  'invalid-data': permanent('the settings of the run are not valid.'),
  'database-unavailable': retryable('chat storage or the chat folder is unavailable right now.'),
  'database-damaged': permanent(WORKSPACE_DATABASE_DAMAGED),
  'worker-overloaded': retryable('chat storage is busy right now.'),
}

const EXECUTION_REFUSALS: Readonly<Record<ExecutionServiceError['reason'], Refusal>> = {
  'service-stopped': STOPPING,
  'background-failure': retryable('the agent could not be launched.'),
  'invalid-options': permanent('Watchtower cannot start runs in this session.'),
  'unsupported-access-mode': permanent('the connection does not support the access mode of the run.'),
  'access-not-applied': permanent('the agent did not apply the access mode of the run.'),
  'scratch-inside-git': permanent(
    'chats without a project are off because the Watchtower data folder is inside a Git repository.',
  ),
}

const gitInitializationReason = (error: WorkspaceStoreError) =>
  gitInitializationConflictMessages.find(message => message === error.message)

/** Only a turn that is already active takes a queued message: a chat without a Run has nothing to pump its queue. */
export const isActiveTurnConflict = (error: StartError) =>
  error instanceof WorkspaceStoreError &&
  error.code === 'admission-conflict' &&
  gitInitializationReason(error) === undefined

/** Fixed text per code: the error's own message is not written for an agent. */
const refusalOf = (error: StartError): Refusal => {
  if (!(error instanceof WorkspaceStoreError)) return EXECUTION_REFUSALS[error.reason]
  const initializingGit = gitInitializationReason(error)
  return initializingGit ? retryable(initializingGit) : STORE_REFUSALS[error.code]
}

const PERMANENT_ADVICE = 'Do not retry; tell the user.'

const codeOf = (error: StartError) =>
  error instanceof WorkspaceStoreError && error.code === 'command-conflict' ? 'conflict' : 'unavailable'

export const logFirstRunRefusal = (op: 'chat_open' | 'chat_send', error: StartError) =>
  Effect.logWarning('chat.first-run.refused').pipe(
    Effect.annotateLogs({
      event: 'chat.first-run.refused',
      op,
      code: error instanceof WorkspaceStoreError ? error.code : error.reason,
    }),
  )

export const openedChatRefusal = (error: StartError, link: string, hasClientRequestId: boolean) => {
  const refusal = refusalOf(error)
  const advice = !refusal.retryable
    ? PERMANENT_ADVICE
    : hasClientRequestId
      ? 'Call chat_open again with the same clientRequestId to retry.'
      : 'The user can send its first message from that chat.'
  return new ChatMessageError({
    code: codeOf(error),
    message: `The chat ${link} was opened, but its first run could not start: ${refusal.reason} ${advice}`,
  })
}

export const firstMessageRefusal = (error: StartError) => {
  const refusal = refusalOf(error)
  return new ChatMessageError({
    code: codeOf(error),
    message: `The message could not be delivered: ${refusal.reason} ${refusal.retryable ? 'Try again later.' : PERMANENT_ADVICE}`,
  })
}
