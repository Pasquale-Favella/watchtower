import { readOrbChats } from '@watchtower/core/application/queries/orb-chats-query'
import { WorkspaceStore } from '@watchtower/core/ports/workspace-store'
import type { AgentDriverEvent } from '@watchtower/shared/schemas/execution'
import { WorkspaceStoreError } from '@watchtower/shared/schemas/workspace-store'
import { describe, expect, it } from '@watchtower/test-support/effect'
import * as Effect from 'effect/Effect'
import * as TestClock from 'effect/testing/TestClock'

import { WorkspaceStoreLive } from '../src/sqlite/workspace/workspace-store.js'

const at = (minute: number) => `2026-12-30T10:${String(minute).padStart(2, '0')}:00.000Z`
const NOW = Date.parse(at(30))
const EPOCH = 7
type Store = WorkspaceStore['Service']

const project = (id: string, extra: object = {}) => ({
  project: { id: id as never, name: `Project ${id}`, createdAt: at(0), updatedAt: at(0), ...extra },
  mainCheckout: { id: `co-${id}` as never, kind: 'directory' as const, path: `C:/${id}`, createdAt: at(0) },
})

const withStore = <A, E>(use: (store: Store) => Effect.Effect<A, E>) =>
  Effect.gen(function* () {
    const store = yield* WorkspaceStore
    yield* TestClock.setTime(NOW)
    yield* store.registerProject(project('p'))
    return yield* use(store)
  }).pipe(Effect.provide(WorkspaceStoreLive({ filename: ':memory:' })))

const openChat = (store: Store, id: string, projectId = 'p') =>
  store.createTask({
    task: { id: id as never, projectId: projectId as never, title: `Chat ${id}`, description: '', createdAt: at(0) },
    conversation: { id: `c-${id}` as never, title: `Chat ${id}`, createdAt: at(0) },
  })

const startRun = Effect.fnUntraced(function* (store: Store, id: string, minute: number, projectId = 'p') {
  const runId = `run-${id}-${minute}` as never
  yield* store.beginRun({
    commandId: `cmd-${runId}`,
    issuedAt: at(minute),
    runId,
    taskId: id as never,
    conversationId: `c-${id}` as never,
    checkoutId: `co-${projectId}` as never,
    provisionalAgentSessionId: `session-${runId}`,
    generation: 1,
    driverId: 'codex',
    connectionId: 'codex-1',
    prompt: 'Go on',
  })
  yield* store.claimDispatch(runId, EPOCH, at(minute))
  yield* store.bindNativeSession(runId, {
    ownerEpoch: EPOCH,
    nativeSessionId: `native-${runId}`,
    generation: 1,
    recordedAt: at(minute),
  })
  yield* store.acknowledgeDispatch(runId, {
    ownerEpoch: EPOCH,
    nativeSessionId: `native-${runId}`,
    nativeTurnId: `turn-${runId}`,
    acknowledgedAt: at(minute),
  })
  return {
    runId,
    record: (minuteOf: number, event: AgentDriverEvent) =>
      store.recordDriverEvent(runId, {
        ownerEpoch: EPOCH,
        generation: 1,
        eventId: `${runId}-${minuteOf}-${event.kind}`,
        occurredAt: at(minuteOf),
        event,
      }),
  }
})

const request = (runId: never, kind: 'approval' | 'question', command = 'pnpm db:migrate'): AgentDriverEvent => ({
  kind: 'requestPending',
  request: {
    requestId: `ask-${String(runId)}`,
    runId,
    generation: 1,
    kind,
    prompt: 'May I go on?',
    questions:
      kind === 'question'
        ? [{ id: 'q', prompt: '24 or 48?', multiSelect: false, options: [{ id: '24', label: '24' }] }]
        : [],
    ...(kind === 'approval' ? { options: [{ id: 'once', label: 'Approve', kind: 'allow' as const }] } : {}),
    ...(kind === 'approval' ? { tool: { category: 'command', command } } : {}),
  },
})

const propose = (store: Store, id: string, afterRunId: never) =>
  store.createDirectorProposal({
    id: `proposal-${id}` as never,
    taskId: id as never,
    conversationId: `c-${id}` as never,
    afterRunId,
    outcome: 'message',
    reason: 'It asks whether to go on.',
    message: 'Yes, go on.',
    createdAt: at(20),
  })

const states = (store: Store, taskIds: ReadonlyArray<string> = []) =>
  store
    .listChatActivity({ endedAfter: at(5), taskIds: taskIds as never })
    .pipe(Effect.map(chats => Object.fromEntries(chats.map(chat => [chat.taskId, chat.state]))))

describe('chat activity', () => {
  it.effect('tells what each chat does, from its last Run', () =>
    withStore(store =>
      Effect.gen(function* () {
        for (const id of ['asks', 'works', 'failed', 'finished', 'old', 'stopped', 'never']) yield* openChat(store, id)
        const asks = yield* startRun(store, 'asks', 6)
        yield* asks.record(9, request(asks.runId, 'approval'))
        yield* startRun(store, 'works', 7)
        yield* (yield* startRun(store, 'failed', 6)).record(8, { kind: 'turnFailed', message: 'Closed' })
        yield* (yield* startRun(store, 'finished', 6)).record(8, { kind: 'turnCompleted' })
        yield* (yield* startRun(store, 'old', 1)).record(2, { kind: 'turnCompleted' })
        yield* (yield* startRun(store, 'stopped', 6)).record(8, { kind: 'turnInterrupted' })

        expect(yield* states(store)).toEqual({
          asks: 'waiting',
          works: 'working',
          failed: 'failed',
          finished: 'finished',
        })
        expect(yield* states(store, ['old'])).toMatchObject({ old: 'idle' })
        const [first] = yield* store.listChatActivity({ endedAfter: at(5), taskIds: [] })
        expect(first).toEqual({
          taskId: 'asks',
          conversationId: 'c-asks',
          projectId: 'p',
          projectName: 'Project p',
          title: 'Chat asks',
          state: 'waiting',
          since: at(9),
        })
      }),
    ),
  )

  it.effect('asks the user to check a Run that lost its worker', () =>
    withStore(store =>
      Effect.gen(function* () {
        yield* openChat(store, 'lost')
        yield* startRun(store, 'lost', 6)
        yield* store.recoverWorker(EPOCH + 1, at(7))
        expect(yield* states(store)).toEqual({ lost: 'alert' })
      }),
    ),
  )

  it.effect('gives no project name to a chat without a Project', () =>
    withStore(store =>
      Effect.gen(function* () {
        yield* store.registerProject(project('scratch', { isScratch: true }))
        yield* openChat(store, 'loose', 'scratch')
        yield* startRun(store, 'loose', 6, 'scratch')
        const [chat] = yield* store.listChatActivity({ endedAfter: at(5), taskIds: [] })
        expect(chat).toMatchObject({ taskId: 'loose', projectName: null })
      }),
    ),
  )

  it.effect('leaves out archived chats and hidden projects', () =>
    withStore(store =>
      Effect.gen(function* () {
        yield* store.registerProject(project('coach', { isCoach: true }))
        yield* openChat(store, 'hidden', 'coach')
        yield* startRun(store, 'hidden', 6, 'coach')
        yield* openChat(store, 'archived')
        yield* (yield* startRun(store, 'archived', 6)).record(8, { kind: 'turnCompleted' })
        yield* store.setTaskArchived({
          commandId: 'archive',
          updatedAt: at(9),
          taskId: 'archived' as never,
          archived: true,
        } as never)
        expect(yield* states(store)).toEqual({})
      }),
    ),
  )
})

describe('orb chats', () => {
  it.effect('lists what needs the user by urgency and replaces a failed chat with its proposal', () =>
    withStore(store =>
      Effect.gen(function* () {
        for (const id of ['proposed', 'failed', 'question', 'approval', 'long', 'works']) yield* openChat(store, id)
        const proposed = yield* startRun(store, 'proposed', 1)
        yield* proposed.record(2, { kind: 'turnFailed', message: 'Closed' })
        yield* propose(store, 'proposed', proposed.runId)
        yield* (yield* startRun(store, 'failed', 3)).record(4, { kind: 'turnFailed', message: 'Closed' })
        const question = yield* startRun(store, 'question', 5)
        yield* question.record(6, request(question.runId, 'question'))
        const approval = yield* startRun(store, 'approval', 7)
        yield* approval.record(8, request(approval.runId, 'approval'))
        const long = yield* startRun(store, 'long', 9)
        yield* long.record(10, request(long.runId, 'approval', 'x'.repeat(500)))
        yield* startRun(store, 'works', 11)

        const chats = yield* readOrbChats(store)
        expect(chats.attention.map(item => [item.taskId, item._tag])).toEqual([
          ['approval', 'Request'],
          ['long', 'Request'],
          ['question', 'Request'],
          ['proposed', 'Proposal'],
        ])
        expect(chats.attention[0]).toMatchObject({ kind: 'approval', request: { requestId: 'ask-run-approval-7' } })
        expect(chats.attention[1]).toMatchObject({ kind: 'approval', text: 'May I go on?', request: null })
        expect(chats.attention[2]).toMatchObject({ kind: 'question', text: '24 or 48?' })
        expect(chats.attention[3]).toMatchObject({ projectName: 'Project p', message: 'Yes, go on.' })
        expect(chats.failed.map(chat => chat.taskId)).toEqual(['failed'])
        expect(chats.working.map(chat => chat.taskId)).toEqual(['works'])
        expect(chats.summary).toEqual({
          approvals: 2,
          questions: 1,
          alerts: 0,
          proposals: 1,
          working: 1,
          ended: [{ failed: true, since: at(4) }],
        })

        yield* store.dismissDirectorProposal({ proposalId: 'proposal-proposed' as never, dismissedAt: at(21) })
        expect((yield* readOrbChats(store)).summary).toMatchObject({ proposals: 0, ended: [{}, {}] })
      }),
    ),
  )

  it.effect('keeps the other chats when one request cannot be read', () =>
    withStore(store =>
      Effect.gen(function* () {
        for (const id of ['broken', 'fine']) {
          yield* openChat(store, id)
          const run = yield* startRun(store, id, 5)
          yield* run.record(6, request(run.runId, 'approval'))
        }
        const chats = yield* readOrbChats({
          ...store,
          listPendingRuntimeRequests: (taskId, ...rest) =>
            taskId === ('broken' as never)
              ? Effect.fail(new WorkspaceStoreError({ code: 'invalid-data', message: 'Unreadable' }))
              : store.listPendingRuntimeRequests(taskId, ...rest),
        })
        expect(chats.attention.map(item => [item.taskId, 'request' in item && item.request !== null])).toEqual([
          ['fine', true],
          ['broken', false],
        ])
      }),
    ),
  )
})
