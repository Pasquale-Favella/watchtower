import {
  type ChatActivity,
  ORB_ATTENTION_MAX,
  ORB_ENDED_MAX,
  ORB_WORKING_MAX,
  type OrbAttention,
  type OrbChat,
  type OrbChats,
} from '@watchtower/shared/schemas/orb-chats'
import type { WorkspaceStoreError } from '@watchtower/shared/schemas/workspace-store'
import * as Clock from 'effect/Clock'
import * as Duration from 'effect/Duration'
import * as Effect from 'effect/Effect'

import { canAnswerQuickly } from '../../domain/workspace/quick-answer.js'
import type { WorkspaceStore } from '../../ports/workspace-store.js'

const ENDED_WITHIN = Duration.toMillis('1 day')
const TEXT_MAX_CHARS = 400
const PROPOSALS_MAX = 50

const RANK = { approval: 0, question: 1, Alert: 2, Proposal: 3 } as const
const rank = (item: OrbAttention) => RANK[item._tag === 'Request' ? item.kind : item._tag]

const chatOf = ({ taskId, conversationId, projectId, projectName, title, since }: ChatActivity): OrbChat => ({
  taskId,
  conversationId,
  projectId,
  projectName,
  title,
  since,
})

const readRequest = Effect.fnUntraced(function* (
  store: WorkspaceStore['Service'],
  activity: ChatActivity,
): Effect.fn.Return<OrbAttention, WorkspaceStoreError> {
  // One unreadable request must not hide the other chats: the user still finds it in its chat.
  const request = yield* store.listPendingRuntimeRequests(activity.taskId, 0, 1).pipe(
    Effect.map(page => page.items[0]?.request),
    Effect.catchIf(
      error => error.code === 'invalid-data',
      () => Effect.succeed(undefined),
    ),
  )
  const chat = chatOf(activity)
  if (!request) return { _tag: 'Request', ...chat, kind: 'question', text: '', request: null }
  const text = request.kind === 'question' ? (request.questions[0]?.prompt ?? request.prompt) : request.prompt
  return {
    _tag: 'Request',
    ...chat,
    kind: request.kind,
    text: text.trim().slice(0, TEXT_MAX_CHARS),
    request: canAnswerQuickly(request) ? request : null,
  }
})

/** Reads the store only: it never starts the execution owner. */
export const readOrbChats = Effect.fn('OrbChats.read')(function* (
  store: WorkspaceStore['Service'],
): Effect.fn.Return<OrbChats, WorkspaceStoreError> {
  const now = yield* Clock.currentTimeMillis
  const proposals = yield* store.listDirectorProposals({ waitingOnly: true, limit: PROPOSALS_MAX })
  const activity = yield* store.listChatActivity({
    endedAfter: new Date(now - ENDED_WITHIN).toISOString(),
    taskIds: proposals.map(proposal => proposal.taskId),
  })
  const waiting = activity.filter(chat => chat.state === 'waiting')
  const requests = yield* Effect.forEach(waiting, chat => readRequest(store, chat))
  const chats = new Map(activity.map(chat => [chat.taskId, chat]))
  const proposed = proposals.flatMap((proposal): ReadonlyArray<OrbAttention> => {
    const chat = chats.get(proposal.taskId)
    if (!chat || chat.state === 'waiting' || chat.state === 'alert' || chat.state === 'working') return []
    const { id: proposalId, outcome, reason, excerpt, message, createdAt: since } = proposal
    return [{ _tag: 'Proposal', ...chatOf(chat), since, proposalId, outcome, reason, excerpt, message }]
  })
  const alerts = activity
    .filter(chat => chat.state === 'alert')
    .map((chat): OrbAttention => ({ _tag: 'Alert', ...chatOf(chat) }))
  const working = activity.filter(chat => chat.state === 'working').map(chatOf)
  const covered = new Set(proposed.map(item => item.taskId))
  const ended = activity.filter(
    chat => (chat.state === 'failed' || chat.state === 'finished') && !covered.has(chat.taskId),
  )
  const approvals = requests.filter(item => item._tag === 'Request' && item.kind === 'approval').length
  return {
    summary: {
      approvals,
      questions: requests.length - approvals,
      alerts: alerts.length,
      proposals: proposed.length,
      working: working.length,
      ended: ended.slice(0, ORB_ENDED_MAX).map(({ state, since }) => ({ failed: state === 'failed', since })),
    },
    attention: [...requests, ...alerts, ...proposed]
      .sort((a, b) => rank(a) - rank(b) || Date.parse(a.since) - Date.parse(b.since))
      .slice(0, ORB_ATTENTION_MAX),
    working: working.slice(0, ORB_WORKING_MAX),
    failed: ended
      .filter(chat => chat.state === 'failed')
      .slice(0, ORB_ATTENTION_MAX)
      .map(chatOf),
  }
})
