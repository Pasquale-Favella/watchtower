import { agentRunIdSchema, conversationIdSchema, taskIdSchema } from '@watchtower/shared/schemas/workspace'
import type { BeginRunCommand } from '@watchtower/shared/schemas/workspace-store'
import * as Effect from 'effect/Effect'

import type { WorkspaceStore } from '../../src/ports/workspace-store.js'

// A source chat for fork tests: one Project, one chat and two answered turns.

export const at = (second: number) => `2026-10-29T10:00:${String(second).padStart(2, '0')}Z`
export const project = {
  id: 'project-fork' as never,
  name: 'Fork project',
  repositoryIdentity: 'repo:fork',
  createdAt: at(0),
  updatedAt: at(0),
}
export const checkout = { id: 'checkout-fork' as never, kind: 'main' as const, path: 'C:/repo-fork', createdAt: at(0) }
export const sourceTaskId = taskIdSchema.make('task-source')
export const sourceConversationId = conversationIdSchema.make('conversation-source')
const task = {
  id: sourceTaskId,
  projectId: project.id,
  title: 'Refactor the parser',
  description: '',
  createdAt: at(0),
}
const conversation = { id: sourceConversationId, title: 'Refactor the parser', createdAt: at(0) }
export const firstRun = agentRunIdSchema.make('run-first')
export const secondRun = agentRunIdSchema.make('run-second')

export const begin = (runId: typeof firstRun, prompt: string, second: number): BeginRunCommand => ({
  commandId: `begin-${runId}`,
  issuedAt: at(second),
  runId,
  taskId: sourceTaskId,
  conversationId: sourceConversationId,
  checkoutId: checkout.id,
  provisionalAgentSessionId: `session-${runId}`,
  generation: 1,
  driverId: 'codex',
  connectionId: 'connection-codex',
  modelId: 'gpt-fork',
  modeId: 'plan',
  accessMode: 'auto',
  prompt,
})

type Store = WorkspaceStore['Service']

/** One answered turn: the Run starts, streams its answer and completes. */
const answer = Effect.fnUntraced(function* (
  store: Store,
  runId: typeof firstRun,
  prompt: string,
  text: string,
  second: number,
) {
  yield* store.beginRun(begin(runId, prompt, second))
  yield* store.claimDispatch(runId, 7, at(second + 1))
  yield* store.acknowledgeDispatch(runId, {
    ownerEpoch: 7,
    nativeSessionId: `native-${runId}`,
    nativeTurnId: `turn-${runId}`,
    acknowledgedAt: at(second + 1),
  })
  yield* store.recordDriverEvent(runId, {
    ownerEpoch: 7,
    generation: 1,
    eventId: `text-${runId}`,
    occurredAt: at(second + 2),
    event: { kind: 'textDelta', text },
  })
  yield* store.recordDriverEvent(runId, {
    ownerEpoch: 7,
    generation: 1,
    eventId: `done-${runId}`,
    occurredAt: at(second + 3),
    event: { kind: 'turnCompleted', nativeTurnId: `turn-${runId}` },
  })
})

/** A chat with two answered turns: the fork point and a later turn the fork must leave out. */
export const seedSourceChat = Effect.fnUntraced(function* (store: Store) {
  yield* store.registerProject({ project, mainCheckout: checkout })
  yield* store.createTask({ task, conversation })
  yield* answer(store, firstRun, 'Where does the parser start?', 'It starts in lexer.ts.', 2)
  yield* answer(store, secondRun, 'Rename it to tokenizer', 'Renamed the lexer to tokenizer.', 10)
})
