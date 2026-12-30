import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import { directorCheckSchedule } from '@watchtower/core/domain/director/check-schedule'
import { WorkspaceStore } from '@watchtower/core/ports/workspace-store'
import { chatMessageBody } from '@watchtower/shared/chat-message-text'
import {
  type CreateDirectorProposalCommand,
  DEFAULT_DIRECTOR_SETTINGS,
  DIRECTOR_LESSONS_MAX,
  type DirectorLesson,
} from '@watchtower/shared/schemas/director'
import type { AgentAccessMode } from '@watchtower/shared/schemas/execution'
import type { BeginRunCommand } from '@watchtower/shared/schemas/workspace-store'
import { describe, expect, it } from '@watchtower/test-support/effect'
import * as Effect from 'effect/Effect'

import { WorkspaceStoreLive } from '../src/sqlite/workspace/workspace-store.js'

const ts = '2026-12-30T10:00:00.000Z'
const later = '2026-12-30T10:05:00.000Z'
const project = { id: 'p-1' as never, name: 'Project', createdAt: ts, updatedAt: ts }
const checkout = { id: 'co-1' as never, kind: 'directory' as const, path: 'C:/one', createdAt: ts }
const director = { id: 'workspace-director-project' as never, name: 'Director', isDirector: true }
const taskId = 't-1' as never
const conversationId = 'c-1' as never
const EPOCH = 7

const withStore = <A, E>(
  use: (store: WorkspaceStore['Service']) => Effect.Effect<A, E>,
  filename = ':memory:',
): Effect.Effect<A, unknown> =>
  Effect.flatMap(WorkspaceStore, use).pipe(Effect.provide(WorkspaceStoreLive({ filename }))) as Effect.Effect<
    A,
    unknown
  >

const runOnce = Effect.fnUntraced(function* (
  store: WorkspaceStore['Service'],
  runId: string,
  outcome: 'failed' | 'uncertain' | 'live',
  accessMode: AgentAccessMode = 'auto-accept-edits',
  message: Partial<
    Pick<BeginRunCommand, 'origin' | 'chatSender' | 'director' | 'attachments' | 'nativeSessionId'>
  > = {},
) {
  yield* store.beginRun({
    commandId: `cmd-${runId}`,
    issuedAt: ts,
    runId: runId as never,
    taskId,
    conversationId,
    checkoutId: checkout.id,
    provisionalAgentSessionId: `session-${runId}`,
    generation: 1,
    driverId: 'claude-agent-sdk',
    connectionId: 'claude-1',
    prompt: 'Fix the test',
    accessMode,
    ...message,
  })
  if (outcome === 'live') return
  yield* store.claimDispatch(runId as never, EPOCH, ts)
  yield* store.failDispatch(
    runId as never,
    {
      ownerEpoch: EPOCH,
      occurredAt: ts,
      outcome,
      reason: 'launch-failed',
    } as never,
  )
})

const openChat = Effect.fnUntraced(function* (store: WorkspaceStore['Service']) {
  yield* store.registerProject({ project, mainCheckout: checkout })
  yield* store.createTask({
    task: { id: taskId, projectId: project.id, title: 'Fix the test', description: '', createdAt: ts },
    conversation: { id: conversationId, title: 'Fix the test', createdAt: ts },
  })
})

const proposal: CreateDirectorProposalCommand = {
  id: 'proposal-1' as never,
  taskId,
  conversationId,
  afterRunId: 'run-1' as never,
  outcome: 'message',
  reason: 'The agent asks whether to go on.',
  message: 'Yes, go on.',
  createdAt: later,
}
const approval = {
  proposalId: proposal.id,
  approvedBy: 'user' as const,
  message: 'Yes, and run the tests.',
  approvedAt: later,
}
const chats = (store: WorkspaceStore['Service']) =>
  store.listDirectorChats({ projectIds: [project.id], stoppedAfter: '2026-12-29T00:00:00Z' })

describe('Director storage', () => {
  it.effect('keeps settings, and the chat with Director, across a restart', () =>
    Effect.gen(function* () {
      const directory = mkdtempSync(join(tmpdir(), 'watchtower-director-'))
      const filename = join(directory, 'workspace.db')
      const settings = {
        ...DEFAULT_DIRECTOR_SETTINGS,
        mode: 'learning' as const,
        projectIds: [project.id],
        agent: { driverId: 'codex-app-server', connectionId: 'codex-1', modelId: 'model-a', modeId: null },
      }
      yield* Effect.gen(function* () {
        yield* withStore(
          store =>
            Effect.gen(function* () {
              expect(yield* store.readDirectorSettings()).toEqual(DEFAULT_DIRECTOR_SETTINGS)
              expect(yield* store.getDirectorChat()).toBeNull()
              yield* store.saveDirectorSettings({
                settings,
                schedule: directorCheckSchedule(settings, Date.parse(ts)),
              })
              yield* store.registerProject({
                project: { ...director, createdAt: ts, updatedAt: ts },
                mainCheckout: { ...checkout, id: 'co-director' as never, path: 'C:/director' },
              })
              yield* store.createTask({
                task: { id: 't-d' as never, projectId: director.id, title: 'Director', description: '', createdAt: ts },
                conversation: { id: 'c-d' as never, title: 'Director', createdAt: ts },
              })
            }),
          filename,
        )
        yield* withStore(
          store =>
            Effect.gen(function* () {
              yield* store.sweepCoachChats()
              expect(yield* store.readDirectorSettings()).toEqual(settings)
              expect(yield* store.getDirectorChat()).toEqual({ taskId: 't-d', conversationId: 'c-d' })
            }),
          filename,
        )
      }).pipe(Effect.ensuring(Effect.sync(() => rmSync(directory, { recursive: true, force: true }))))
    }),
  )

  it.effect('hides its Project and admits one active chat', () =>
    withStore(store =>
      Effect.gen(function* () {
        yield* store.registerProject({
          project: { ...director, createdAt: ts, updatedAt: ts },
          mainCheckout: { ...checkout, path: 'C:/director' },
        })
        const chat = (id: string) => ({
          task: { id: `t-${id}` as never, projectId: director.id, title: 'Director', description: '', createdAt: ts },
          conversation: { id: `c-${id}` as never, title: 'Director', createdAt: ts },
        })
        yield* store.createTask(chat('one'))
        expect((yield* store.listProjects()).items).toEqual([])
        expect((yield* store.listTasks(director.id)).items).toEqual([])
        expect(yield* Effect.flip(store.createTask(chat('two')))).toMatchObject({ code: 'admission-conflict' })
        yield* store.setTaskArchived({
          commandId: 'archive',
          taskId: 't-one' as never,
          archived: true,
          updatedAt: later,
        })
        yield* store.createTask(chat('two'))
        expect(yield* store.getDirectorChat()).toEqual({ taskId: 't-two', conversationId: 'c-two' })
      }),
    ),
  )

  it.effect('reads the facts of stopped chats in the chosen Projects only', () =>
    withStore(store =>
      Effect.gen(function* () {
        yield* openChat(store)
        expect(yield* chats(store)).toEqual([])
        yield* runOnce(store, 'run-1', 'failed')
        expect(yield* chats(store)).toEqual([
          {
            taskId,
            conversationId,
            projectId: project.id,
            title: 'Fix the test',
            runId: 'run-1',
            runStatus: 'failed',
            stoppedAt: ts,
            accessMode: 'auto-accept-edits',
            stoppedByUser: false,
            pendingRequest: false,
            queued: false,
            activeDelegation: false,
            handled: false,
            checks: 0,
            checkAttempts: 0,
            directorMessages: 0,
          },
        ])
        expect(yield* store.listDirectorChats({ projectIds: [], stoppedAfter: ts })).toEqual([])
        expect(yield* store.listDirectorChats({ projectIds: ['p-2' as never], stoppedAfter: ts })).toEqual([])
        yield* store.createDirectorProposal(proposal)
        expect(yield* chats(store)).toMatchObject([{ handled: true }])
      }),
    ),
  )

  it.effect('delivers an approved message once, with the access mode the chat last had', () =>
    withStore(store =>
      Effect.gen(function* () {
        yield* openChat(store)
        yield* runOnce(store, 'run-1', 'failed', 'auto')
        yield* store.createDirectorProposal(proposal)
        const sent = yield* store.approveDirectorProposal(approval)
        expect(sent).toMatchObject({ status: 'sent', message: 'Yes, go on.', sentMessage: approval.message })
        yield* store.approveDirectorProposal(approval)
        const queued = (yield* store.listQueuedFollowUps(conversationId)).items
        expect(queued).toHaveLength(1)
        expect(queued[0]).toMatchObject({
          accessMode: 'auto',
          origin: 'director',
          director: { proposalId: proposal.id, approvedBy: 'user' },
        })
        expect(chatMessageBody(queued[0]!.prompt)).toBe(approval.message)
        const claim = yield* store.claimOutboxEffects({ ownerEpoch: EPOCH, now: Date.parse(later), limit: 10 })
        expect(claim.entries.map(entry => entry.effect)).toEqual([
          { _tag: 'followUp.pump', reason: 'director-message' },
        ])

        const head = (yield* store.listQueuedFollowUpHeads()).items[0]!
        yield* store.promoteNextFollowUp(conversationId, {
          commandId: `promote:${head.commandId}`,
          issuedAt: later,
          runId: 'run-2' as never,
          taskId,
          conversationId,
          checkoutId: checkout.id,
          provisionalAgentSessionId: 'session-2',
          generation: 1,
          driverId: 'claude-agent-sdk',
          connectionId: 'claude-1',
          prompt: head.prompt,
        })
        const page = yield* store.readConversationPage(conversationId, 0, 100)
        expect(page.items.flatMap(item => (item.userMessage ? [item.userMessage.origin] : []))).toEqual([
          undefined,
          'director',
        ])
        expect((yield* chats(store))[0]).toMatchObject({ runId: 'run-2', directorMessages: 0 })
      }),
    ),
  )

  it.effect('starts a failed turn again with its own message, and only a failed one', () =>
    withStore(store =>
      Effect.gen(function* () {
        yield* openChat(store)
        yield* runOnce(store, 'run-1', 'failed')
        const retry = { ...proposal, outcome: 'retry' as const, message: null }
        yield* store.createDirectorProposal(retry)
        const approveRetry = store.approveDirectorProposal({ ...approval, approvedBy: 'director', message: null })
        expect(yield* approveRetry).toMatchObject({ status: 'sent', sentMessage: null, result: null })
        yield* approveRetry
        const queued = (yield* store.listQueuedFollowUps(conversationId)).items
        expect(queued).toMatchObject([{ director: { proposalId: proposal.id, approvedBy: 'director', retry: true } }])
        expect(chatMessageBody(queued[0]!.prompt)).toBe('Fix the test')
      }),
    ),
  )

  it.effect('keeps the sender and the attachments of the message it starts again', () =>
    withStore(store =>
      Effect.gen(function* () {
        yield* openChat(store)
        const sender = { taskId: 't-2', conversationId: 'c-2', runId: 'r-2', title: 'Release', hop: 1 } as never
        const attachments = [
          { id: 'a'.repeat(64), name: 'notes.md', mediaType: 'text/markdown', size: 1, source: 'file' as const },
        ]
        yield* runOnce(store, 'run-1', 'failed', undefined, { origin: 'chat', chatSender: sender, attachments })
        yield* store.createDirectorProposal({ ...proposal, outcome: 'retry', message: null })
        yield* store.approveDirectorProposal({ ...approval, message: null })
        expect((yield* store.listQueuedFollowUps(conversationId)).items).toMatchObject([
          { attachments, director: { retry: true, sender } },
        ])
        expect(yield* store.listDirectorProposals({ waitingOnly: false, limit: 1 })).toMatchObject([
          { queued: true, result: null },
        ])
      }),
    ),
  )

  it.effect.each([
    [{ origin: 'user' }, {}],
    [{ origin: 'delegation' }, { author: 'delegation' }],
    [{ origin: 'director', approval: { approvedBy: 'user' } }, {}],
    [{ origin: 'director', approval: { approvedBy: 'director' } }, { author: 'director' }],
    [{ origin: 'director', approval: { approvedBy: 'user', retry: true, author: 'director' } }, { author: 'director' }],
  ] as const)('keeps who wrote the message it starts again: %j', ([written, author]) =>
    withStore(store =>
      Effect.gen(function* () {
        yield* openChat(store)
        yield* runOnce(store, 'run-1', 'failed', undefined, {
          origin: written.origin,
          ...('approval' in written ? { director: { proposalId: 'proposal-0' as never, ...written.approval } } : {}),
        })
        yield* store.createDirectorProposal({ ...proposal, outcome: 'retry', message: null })
        yield* store.approveDirectorProposal({ ...approval, message: null })
        const [queued] = (yield* store.listQueuedFollowUps(conversationId)).items
        expect(queued?.director).toEqual({ proposalId: proposal.id, approvedBy: 'user', retry: true, ...author })
      }),
    ),
  )

  it.effect('refuses to approve a message proposal without a message', () =>
    withStore(store =>
      Effect.gen(function* () {
        yield* openChat(store)
        yield* runOnce(store, 'run-1', 'failed')
        yield* store.createDirectorProposal(proposal)
        expect(
          yield* Effect.flip(store.approveDirectorProposal({ ...approval, approvedBy: 'director', message: null })),
        ).toMatchObject({
          code: 'invalid-transition',
        })
      }),
    ),
  )

  it.effect('keeps the lesson of an approval only when the message leaves', () =>
    withStore(store =>
      Effect.gen(function* () {
        const lesson = (id: string): DirectorLesson => ({
          id: id as never,
          text: `Rule ${id}`,
          scope: { _tag: 'everywhere' },
          paused: false,
          createdAt: ts,
          updatedAt: ts,
        })
        yield* openChat(store)
        yield* runOnce(store, 'run-1', 'failed')
        yield* store.createDirectorProposal(proposal)
        for (let index = 0; index < DIRECTOR_LESSONS_MAX; index++) yield* store.saveDirectorLesson(lesson(`l-${index}`))
        const full = yield* Effect.flip(store.approveDirectorProposal({ ...approval, lesson: lesson('new') }))
        expect(full.code).toBe('admission-conflict')
        expect((yield* store.listQueuedFollowUps(conversationId)).items).toEqual([])
        yield* store.deleteDirectorLesson('l-0' as never)
        const taught = { ...approval, lesson: lesson('new') }
        expect(yield* store.approveDirectorProposal(taught)).toMatchObject({ status: 'sent' })
        yield* store.approveDirectorProposal({ ...approval, lesson: lesson('again') })
        const ids = (yield* store.listDirectorLessons()).map(item => item.id)
        expect(ids).toContain('new')
        expect(ids).not.toContain('again')
      }),
    ),
  )

  it.effect('continues the session a failed launch asked for', () =>
    withStore(store =>
      Effect.gen(function* () {
        yield* openChat(store)
        yield* runOnce(store, 'run-0', 'live')
        yield* store.claimDispatch('run-0' as never, EPOCH, ts)
        yield* store.acknowledgeDispatch('run-0' as never, {
          ownerEpoch: EPOCH,
          nativeSessionId: 'native-1',
          acknowledgedAt: ts,
        })
        yield* store.recordDriverEvent(
          'run-0' as never,
          {
            ownerEpoch: EPOCH,
            generation: 1,
            eventId: 'end',
            occurredAt: ts,
            event: { kind: 'turnCompleted' },
          } as never,
        )
        yield* runOnce(store, 'run-1', 'failed', 'auto', { nativeSessionId: 'native-1' })
        yield* store.createDirectorProposal(proposal)
        yield* store.approveDirectorProposal(approval)
        expect((yield* store.listQueuedFollowUpHeads()).items[0]?.context).toMatchObject({
          runStatus: 'failed',
          nativeSessionId: 'native-1',
          sessionStatus: 'active',
          generation: 1,
        })
      }),
    ),
  )

  it.effect('sends nothing to a chat that moved on', () =>
    withStore(store =>
      Effect.gen(function* () {
        yield* openChat(store)
        yield* runOnce(store, 'run-1', 'failed')
        yield* store.createDirectorProposal(proposal)
        yield* runOnce(store, 'run-2', 'live')
        expect(yield* store.approveDirectorProposal(approval)).toMatchObject({ status: 'expired', sentMessage: null })
        expect((yield* store.listQueuedFollowUps(conversationId)).items).toEqual([])
        expect(yield* store.listDirectorProposals({ waitingOnly: true, limit: 10 })).toEqual([])
        expect(yield* store.listDirectorProposals({ waitingOnly: false, limit: 10 })).toMatchObject([
          { id: proposal.id, status: 'expired', chatTitle: 'Fix the test', projectId: project.id },
        ])
        const inProject = (projectId: string) =>
          store.listDirectorProposals({ waitingOnly: false, projectId: projectId as never, limit: 10 })
        expect(yield* inProject(project.id)).toHaveLength(1)
        expect(yield* inProject('p-other')).toEqual([])
      }),
    ),
  )

  it.effect.each([
    ['turnCompleted', false],
    ['turnFailed', false],
    ['turnCompleted', true],
  ] as const)('leaves a chat the user stopped alone after %s, not one the app closed on: %s', ([kind, shutdown]) =>
    withStore(store =>
      Effect.gen(function* () {
        yield* openChat(store)
        yield* runOnce(store, 'run-1', 'live')
        yield* store.claimDispatch('run-1' as never, EPOCH, ts)
        yield* store.acknowledgeDispatch('run-1' as never, {
          ownerEpoch: EPOCH,
          nativeSessionId: 'native-1',
          acknowledgedAt: ts,
        })
        yield* store.requestInterrupt('run-1' as never, EPOCH, ts, shutdown)
        yield* store.recordDriverEvent(
          'run-1' as never,
          {
            ownerEpoch: EPOCH,
            generation: 1,
            eventId: 'end',
            occurredAt: ts,
            event: kind === 'turnCompleted' ? { kind } : { kind, code: 'driver-error', message: 'Stopped.' },
          } as never,
        )
        expect(yield* chats(store)).toMatchObject([
          { runStatus: kind === 'turnCompleted' ? 'completed' : 'failed', stoppedByUser: !shutdown },
        ])
        const refused = yield* store.createDirectorProposal(proposal).pipe(
          Effect.as(null),
          Effect.catch(error => Effect.succeed(error.code)),
        )
        expect(refused).toBe(shutdown ? null : 'stale-request')
      }),
    ),
  )

  it.effect.each(['live', 'uncertain'] as const)('refuses a proposal for a chat whose last Run is %s', outcome =>
    withStore(store =>
      Effect.gen(function* () {
        yield* openChat(store)
        yield* runOnce(store, 'run-1', outcome)
        expect(yield* Effect.flip(store.createDirectorProposal(proposal))).toMatchObject({ code: 'stale-request' })
      }),
    ),
  )

  it.effect('takes one proposal per turn, and settles it once', () =>
    withStore(store =>
      Effect.gen(function* () {
        yield* openChat(store)
        yield* runOnce(store, 'run-1', 'failed')
        const created = yield* store.createDirectorProposal(proposal)
        expect(yield* store.createDirectorProposal(proposal)).toEqual(created)
        expect(
          yield* Effect.flip(store.createDirectorProposal({ ...proposal, afterRunId: 'run-9' as never })),
        ).toMatchObject({ code: 'command-conflict' })
        expect(
          yield* Effect.flip(store.createDirectorProposal({ ...proposal, id: 'proposal-2' as never })),
        ).toMatchObject({ code: 'admission-conflict' })
        const dismissal = { proposalId: proposal.id, dismissedAt: later }
        expect(yield* store.dismissDirectorProposal(dismissal)).toMatchObject({ status: 'dismissed' })
        yield* store.dismissDirectorProposal(dismissal)
        expect(
          yield* Effect.flip(store.approveDirectorProposal({ ...approval, approvedBy: 'director' })),
        ).toMatchObject({ code: 'invalid-transition' })
        // The user may change their mind.
        expect(yield* store.approveDirectorProposal(approval)).toMatchObject({ status: 'sent' })
      }),
    ),
  )

  it.effect('saves, pauses and deletes lessons', () =>
    withStore(store =>
      Effect.gen(function* () {
        const lesson: DirectorLesson = {
          id: 'lesson-1' as never,
          text: 'Always run the tests first.',
          scope: { _tag: 'project', projectId: project.id },
          paused: false,
          createdAt: ts,
          updatedAt: ts,
        }
        yield* store.saveDirectorLesson(lesson)
        yield* store.saveDirectorLesson({ ...lesson, paused: true, updatedAt: later })
        expect(yield* store.listDirectorLessons()).toEqual([{ ...lesson, paused: true, updatedAt: later, uses: 0 }])
        yield* openChat(store)
        yield* runOnce(store, 'run-1', 'failed')
        yield* store.createDirectorProposal({ ...proposal, lesson: lesson.text, lessonId: lesson.id })
        expect(yield* store.listDirectorLessons()).toMatchObject([{ id: lesson.id, uses: 1 }])
        yield* store.deleteDirectorLesson(lesson.id)
        expect(yield* store.listDirectorLessons()).toEqual([])
      }),
    ),
  )
})
