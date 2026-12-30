import { chatLink } from '@watchtower/shared/chat-links'
import {
  DIRECTOR_CHECK_RUN_PREFIX,
  DIRECTOR_CHECK_SCHEDULE_ID,
  DIRECTOR_EXCERPT_MAX_CHARS,
  DIRECTOR_PROPOSALS_PAGE_MAX,
  type DirectorChat,
  type DirectorChatFacts,
  type DirectorCheckResult,
  DirectorError,
  type DirectorLesson,
  type DirectorLessonDraft,
  type DirectorLessonId,
  type DirectorLessonScope,
  type DirectorOutcome,
  type DirectorOverview,
  type DirectorProposalView,
  type DirectorSettings,
  directorUnavailable,
  isDirectorCheckRun,
  isDirectorLearnRun,
  isDirectorOwnRun,
} from '@watchtower/shared/schemas/director'
import type { DirectorApproval, DirectorProposalId } from '@watchtower/shared/schemas/director-message'
import type {
  DirectorToolChats,
  DirectorToolContext,
  DirectorToolProposal,
  DirectorToolTranscript,
} from '@watchtower/shared/schemas/director-tools'
import { DEFAULT_AGENT_ACCESS_MODE } from '@watchtower/shared/schemas/execution'
import type { ScheduleRunId } from '@watchtower/shared/schemas/schedule'
import type {
  AgentRunId,
  ConversationId,
  ProjectId,
  TaskId,
  WorkspaceCheckoutId,
} from '@watchtower/shared/schemas/workspace'
import { WorkspaceStoreError } from '@watchtower/shared/schemas/workspace-store'
import * as Clock from 'effect/Clock'
import * as Context from 'effect/Context'
import * as DateTime from 'effect/DateTime'
import * as Effect from 'effect/Effect'
import * as Layer from 'effect/Layer'
import * as Semaphore from 'effect/Semaphore'

import type { OpenTargetConnection } from '../../domain/chats/open-target.js'
import { sendsByItself } from '../../domain/director/autonomy.js'
import { DIRECTOR_CHECK_MAX_CHATS, directorCheckPrompt, lessonsForChat } from '../../domain/director/check-prompt.js'
import { directorCheckSchedule } from '../../domain/director/check-schedule.js'
import {
  automaticallyChecked,
  DIRECTOR_MAX_IDLE_MS,
  type DirectorSkip,
  directorSkip,
  stoppedChats,
} from '../../domain/director/stopped-chats.js'
import { IdGenerator } from '../../ports/id-generator.js'
import { WorkspaceStore } from '../../ports/workspace-store.js'
import { type ScheduleActionResult, skippedAction } from '../scheduling/schedule-runner.js'
import { chatActivity, LIVE_CALLER_STATUSES } from './chat-message-service.js'
import { latestSession, resumableSession } from './chat-session.js'
import { boundedMessage, readTranscript } from './chat-transcript.js'
import type { DelegationCallerScope } from './delegation-service.js'
import { type DirectorAutomations, makeDirectorAutomations } from './director-automations.js'
import { type DirectorLearningCommands, makeDirectorLearning, readLearning } from './director-learning.js'
import { ExecutionService } from './execution-service.js'

export interface DirectorHome {
  readonly projectId: ProjectId
  readonly checkoutId: WorkspaceCheckoutId
}

export interface DirectorServiceOptions {
  readonly prepareHome: Effect.Effect<DirectorHome, unknown>
  readonly timeZone: () => string
  readonly loadConnections: () => Effect.Effect<ReadonlyArray<OpenTargetConnection>>
}

const RUN_SCAN = 200
/** The agent's last words can sit before a few messages of the user. */
const EXCERPT_SCAN = 5
const RECENT_PROPOSALS = 100
const DIRECTOR_CHAT_TITLE = 'Director'
const ORDER_REASON = 'You asked for this in the chat with Director.'
const NEXT_WAITING = 'The user decides in Review. Do not send it yourself.'

const checkRunId = (key: string) => `${DIRECTOR_CHECK_RUN_PREFIX}${key}` as AgentRunId

const chatNotFound = () =>
  new DirectorError({
    code: 'not-found',
    message: 'That chat is not in the projects Director follows. Use director_chats to find chats.',
  })
const lessonNotFound = () => new DirectorError({ code: 'not-found', message: 'That lesson no longer exists.' })
const movedOn = () =>
  new DirectorError({ code: 'chat-moved-on', message: 'That chat moved on, so nothing was sent. Read it again.' })

const NOT_STOPPED: Partial<Record<DirectorSkip, string>> = {
  'not-stopped': 'That chat is still working, or its last turn ended in a way only the user can clear.',
  'stopped-by-user': 'The user stopped that chat, so only they can start it again, by writing in it.',
  'pending-request': 'That chat asks for an approval or an answer that only the user can give.',
  'queued-message': 'A message already waits in that chat.',
  'active-delegation': 'That chat waits for a task it delegated.',
}

const storeFailure = (error: WorkspaceStoreError): DirectorError => {
  switch (error.code) {
    case 'not-found':
      return new DirectorError({ code: 'not-found', message: 'That item no longer exists.' })
    case 'stale-request':
      return movedOn()
    case 'invalid-transition':
      return new DirectorError({
        code: 'invalid-request',
        message: 'That proposal is already closed, or its turn did not fail and needs a message.',
      })
    default:
      return directorUnavailable()
  }
}

const lessonFailure = (error: WorkspaceStoreError): DirectorError => {
  switch (error.code) {
    case 'admission-conflict':
      return new DirectorError({
        code: 'lesson-limit',
        message: 'Director already has the most lessons allowed. Delete one first.',
      })
    case 'invalid-data':
      return new DirectorError({ code: 'invalid-request', message: 'That lesson is empty or too long.' })
    default:
      return storeFailure(error)
  }
}

const toolProposal = (proposal: DirectorProposalView): DirectorToolProposal => {
  const message = proposal.status === 'sent' ? proposal.sentMessage : proposal.message
  return {
    proposal: proposal.id,
    chat: proposal.taskId,
    link: chatLink(proposal.chatTitle, proposal),
    outcome: proposal.outcome,
    status: proposal.status,
    ...(message !== null ? { message } : {}),
    ...(proposal.status === 'waiting' ? { next: NEXT_WAITING } : {}),
  }
}

/** Needs only the store, so showing Director starts no execution owner. */
export const readDirectorOverview = Effect.fn('DirectorService.readDirectorOverview')(function* (
  store: WorkspaceStore['Service'],
): Effect.fn.Return<DirectorOverview, DirectorError> {
  const [settings, chat, waiting, recent, lessons, schedules] = yield* Effect.all([
    store.readDirectorSettings(),
    store.getDirectorChat(),
    store.listDirectorProposals({ waitingOnly: true, limit: DIRECTOR_PROPOSALS_PAGE_MAX }),
    store.listDirectorProposals({ waitingOnly: false, limit: RECENT_PROPOSALS }),
    store.listDirectorLessons(),
    store.listSchedules(),
  ]).pipe(Effect.mapError(storeFailure))
  const runs = chat
    ? (yield* store.readTaskSnapshot(chat.taskId, RUN_SCAN).pipe(Effect.mapError(storeFailure))).runs
    : []
  const session = chat ? yield* latestSession(store, chat, runs).pipe(Effect.mapError(storeFailure)) : undefined
  const schedule = schedules.find(item => item.id === DIRECTOR_CHECK_SCHEDULE_ID)
  return {
    settings,
    chat,
    waiting,
    recent,
    lessons,
    chatSessionId: session?.nativeSessionId ?? null,
    nextCheckAt: schedule?.nextDueAt ?? null,
    lastCheck: schedule?.lastRun ?? null,
  }
})

/** The latest proposals of one project, which busier projects can push out of the overview. */
export const readDirectorActivity = Effect.fn('DirectorService.readDirectorActivity')(function* (
  store: WorkspaceStore['Service'],
  projectId: ProjectId,
) {
  return yield* store
    .listDirectorProposals({ waitingOnly: false, projectId, limit: RECENT_PROPOSALS })
    .pipe(Effect.mapError(storeFailure))
})

export const readDirectorLearning = (store: WorkspaceStore['Service']) =>
  readLearning(store).pipe(Effect.mapError(storeFailure))

/** The caller of a tool is the Run bound to its endpoint, never a tool argument (ADR 0062). */
export class DirectorService extends Context.Service<
  DirectorService,
  {
    readonly saveSettings: (settings: DirectorSettings) => Effect.Effect<void, DirectorError>
    /** Opens the chat with Director, or with `fresh` archives it and opens a new one. */
    readonly openChat: (fresh: boolean) => Effect.Effect<DirectorChat, DirectorError>
    /** The user asked, so it does not wait `idleMinutes`. */
    readonly checkNow: Effect.Effect<DirectorCheckResult, DirectorError>
    readonly findScheduledCheck: (startId: ScheduleRunId) => Effect.Effect<AgentRunId | null, DirectorError>
    /** An automatic check. Ask `findScheduledCheck` first: a start that already has its Run must not check again. */
    readonly scheduledCheck: (startId: ScheduleRunId) => Effect.Effect<ScheduleActionResult, DirectorError>
    readonly approve: (
      proposalId: DirectorProposalId,
      message: string | null,
      lesson?: DirectorLessonDraft,
    ) => Effect.Effect<DirectorProposalView, DirectorError>
    readonly dismiss: (proposalId: DirectorProposalId) => Effect.Effect<DirectorProposalView, DirectorError>
    readonly saveLesson: (
      draft: DirectorLessonDraft & { readonly paused?: boolean | undefined },
      id?: DirectorLessonId,
    ) => Effect.Effect<DirectorLesson, DirectorError>
    readonly deleteLesson: (id: DirectorLessonId) => Effect.Effect<void, DirectorError>

    readonly toolContext: (caller: DelegationCallerScope) => Effect.Effect<DirectorToolContext, DirectorError>
    readonly toolChats: (caller: DelegationCallerScope, all: boolean) => Effect.Effect<DirectorToolChats, DirectorError>
    readonly toolRead: (
      caller: DelegationCallerScope,
      query: { readonly chat: string; readonly limit: number; readonly before?: number | undefined },
    ) => Effect.Effect<DirectorToolTranscript, DirectorError>
    readonly toolPropose: (
      caller: DelegationCallerScope,
      input: {
        readonly chat: string
        readonly outcome: DirectorOutcome
        readonly reason: string
        readonly message?: string | undefined
        readonly lesson?: string | undefined
      },
    ) => Effect.Effect<DirectorToolProposal, DirectorError>
    /** Only a Run the user's own message started may send. */
    readonly toolSend: (
      caller: DelegationCallerScope,
      input: {
        readonly chat: string
        /** Absent starts the failed turn again. */
        readonly message?: string | undefined
        readonly reason?: string | undefined
      },
    ) => Effect.Effect<DirectorToolProposal, DirectorError>
    readonly toolDismiss: (
      caller: DelegationCallerScope,
      proposalId: string,
    ) => Effect.Effect<DirectorToolProposal, DirectorError>
    readonly toolLesson: (
      caller: DelegationCallerScope,
      input: {
        /** Absent for a new lesson. */
        readonly lesson?: string | undefined
        readonly text: string
        readonly scope: DirectorLessonScope['_tag']
        readonly project?: string | undefined
        readonly chat?: string | undefined
      },
    ) => Effect.Effect<DirectorLesson, DirectorError>
    readonly toolForgetLesson: (caller: DelegationCallerScope, lessonId: string) => Effect.Effect<void, DirectorError>
    readonly automations: DirectorAutomations
    readonly learning: DirectorLearningCommands
  }
>()('watchtower/core/application/DirectorService') {
  static readonly layer = (options: DirectorServiceOptions) =>
    Layer.effect(
      DirectorService,
      Effect.gen(function* () {
        const store = yield* WorkspaceStore
        const ids = yield* IdGenerator
        const execution = yield* ExecutionService
        const checking = yield* Semaphore.make(1)

        const now = Effect.map(DateTime.now, DateTime.formatIso)
        const settingsNow = store.readDirectorSettings().pipe(Effect.mapError(storeFailure))
        const lessonsNow = store.listDirectorLessons().pipe(Effect.mapError(storeFailure))

        const recentChats = Effect.fn('DirectorService.recentChats')(function* (settings: DirectorSettings) {
          const at = yield* Clock.currentTimeMillis
          const chats = yield* store
            .listDirectorChats({
              projectIds: settings.projectIds,
              stoppedAfter: DateTime.formatIso(DateTime.makeUnsafe(at - DIRECTOR_MAX_IDLE_MS)),
            })
            .pipe(Effect.mapError(storeFailure))
          return { at, chats }
        })

        const projectNames = Effect.fn('DirectorService.projectNames')(function* (projectIds: Iterable<ProjectId>) {
          const names = new Map<ProjectId, string>()
          for (const id of new Set(projectIds)) {
            const name = yield* store.getProject(id).pipe(
              Effect.map(detail => detail.project.name),
              Effect.catch(error => (error.code === 'not-found' ? Effect.succeed(null) : Effect.fail(error))),
              Effect.mapError(storeFailure),
            )
            if (name !== null) names.set(id, name)
          }
          return names
        })

        const ensureChat = Effect.fn('DirectorService.ensureChat')(function* (home: DirectorHome) {
          const existing = yield* store.getDirectorChat()
          if (existing) return existing
          const key = yield* ids.randomUuid
          const createdAt = yield* now
          const chat: DirectorChat = {
            taskId: `task-${key}` as TaskId,
            conversationId: `conv-${key}` as ConversationId,
          }
          yield* store.createTask({
            commandId: `director-chat:${key}`,
            task: {
              id: chat.taskId,
              projectId: home.projectId,
              title: DIRECTOR_CHAT_TITLE,
              description: '',
              createdAt,
            },
            conversation: { id: chat.conversationId, title: DIRECTOR_CHAT_TITLE, createdAt },
          })
          return chat
        })

        const openChat = Effect.fn('DirectorService.openChat')(function* (fresh: boolean) {
          const home = yield* options.prepareHome.pipe(Effect.mapError(directorUnavailable))
          const existing = fresh ? yield* store.getDirectorChat().pipe(Effect.mapError(storeFailure)) : null
          if (existing) {
            const snapshot = yield* store
              .readTaskSnapshot(existing.taskId, RUN_SCAN)
              .pipe(Effect.mapError(storeFailure))
            if (chatActivity(snapshot, existing.conversationId) !== 'idle')
              return yield* new DirectorError({
                code: 'busy',
                message: 'Director is still working in this chat. Stop it or wait first.',
              })
            yield* store
              .setTaskArchived({
                commandId: `director-archive:${existing.taskId}`,
                taskId: existing.taskId,
                archived: true,
                updatedAt: yield* now,
              })
              .pipe(Effect.mapError(storeFailure))
          }
          return yield* ensureChat(home).pipe(Effect.mapError(storeFailure))
        }, checking.withPermit)

        const startTurn = Effect.fn('DirectorService.startTurn')(function* (turn: {
          readonly key: string
          readonly runId: AgentRunId
          readonly agent: NonNullable<DirectorSettings['agent']>
          readonly prompt: string
        }): Effect.fn.Return<'started' | 'busy', DirectorError> {
          const { key, runId, agent, prompt } = turn
          const home = yield* options.prepareHome.pipe(Effect.mapError(directorUnavailable))
          const chat = yield* ensureChat(home).pipe(Effect.mapError(storeFailure))
          const snapshot = yield* store.readTaskSnapshot(chat.taskId, RUN_SCAN).pipe(Effect.mapError(storeFailure))
          if (chatActivity(snapshot, chat.conversationId) !== 'idle') return 'busy'
          const session = resumableSession(
            yield* latestSession(store, chat, snapshot.runs).pipe(Effect.mapError(storeFailure)),
            agent.connectionId,
            snapshot.runs,
          )
          return yield* execution
            .start({
              commandId: `director-turn:${key}`,
              issuedAt: yield* now,
              runId,
              taskId: chat.taskId,
              conversationId: chat.conversationId,
              checkoutId: home.checkoutId,
              provisionalAgentSessionId: `director-turn-session:${key}`,
              generation: session?.generation ?? 1,
              driverId: agent.driverId,
              connectionId: agent.connectionId,
              prompt,
              attachments: [],
              modelId: agent.modelId,
              modeId: agent.modeId,
              configValues: agent.configValues,
              accessMode: DEFAULT_AGENT_ACCESS_MODE,
              nativeSessionId: session?.nativeSessionId ?? null,
              retryOfRunId: null,
            })
            .pipe(
              Effect.as('started' as const),
              Effect.catch(error =>
                error instanceof WorkspaceStoreError && error.code === 'admission-conflict'
                  ? Effect.succeed('busy' as const)
                  : Effect.logWarning('director.turn.refused').pipe(
                      Effect.annotateLogs({
                        event: 'director.turn.refused',
                        code: error instanceof WorkspaceStoreError ? error.code : error.reason,
                      }),
                      Effect.andThen(Effect.fail(directorUnavailable())),
                    ),
              ),
            )
        })

        const check = Effect.fn('DirectorService.check')(function* (key: string, startedBy: 'user' | 'schedule') {
          const settings = yield* settingsNow
          const { agent } = settings
          if (!agent) return { _tag: 'noAgent' as const }
          if (settings.projectIds.length === 0) return { _tag: 'noProjects' as const }
          const { at, chats } = yield* recentChats(settings)
          const stopped = (
            startedBy === 'user'
              ? stoppedChats(chats, at, 0)
              : automaticallyChecked(stoppedChats(chats, at, settings.idleMinutes))
          ).slice(0, DIRECTOR_CHECK_MAX_CHATS)
          if (stopped.length === 0) return { _tag: 'nothingStopped' as const }
          const names = yield* projectNames(stopped.map(item => item.projectId))
          const started = yield* startTurn({
            key,
            runId: checkRunId(key),
            agent,
            prompt: directorCheckPrompt(
              stopped.map(facts => ({ facts, projectName: names.get(facts.projectId) ?? '' })),
              yield* lessonsNow,
              settings,
            ),
          })
          if (started === 'busy') return { _tag: 'busy' as const }
          if (startedBy === 'schedule')
            yield* store
              .recordDirectorCheck(
                checkRunId(key),
                stopped.map(facts => facts.runId),
              )
              .pipe(Effect.ignore)
          return { _tag: 'started' as const, chats: stopped.length }
        }, checking.withPermit)

        const checkNow = Effect.flatMap(ids.randomUuid, key => check(key, 'user'))

        const findScheduledCheck = Effect.fn('DirectorService.findScheduledCheck')(function* (startId: ScheduleRunId) {
          const chat = yield* store.getDirectorChat().pipe(Effect.mapError(storeFailure))
          if (!chat) return null
          const { runs } = yield* store.readTaskSnapshot(chat.taskId, RUN_SCAN).pipe(Effect.mapError(storeFailure))
          return runs.find(run => run.id === checkRunId(startId))?.id ?? null
        })

        const scheduledCheck = Effect.fn('DirectorService.scheduledCheck')(function* (startId: ScheduleRunId) {
          // The outbox can hold a start prepared before the mode was turned off.
          if ((yield* settingsNow).mode === 'off') return skippedAction('changed')
          const result = yield* check(startId, 'schedule')
          switch (result._tag) {
            case 'started':
              return { status: 'started' as const, reason: null, agentRunId: checkRunId(startId) }
            case 'nothingStopped':
              return skippedAction('nothing-to-do')
            case 'busy':
              return skippedAction('busy')
            case 'noAgent':
            case 'noProjects':
              return skippedAction('not-set-up')
          }
        })

        const newLesson = Effect.fn('DirectorService.newLesson')(function* (
          draft: DirectorLessonDraft,
          origin: Pick<DirectorLesson, 'proposalId' | 'directorRunId'> = {},
        ) {
          const at = yield* now
          return {
            id: `lesson-${yield* ids.randomUuid}` as DirectorLessonId,
            text: draft.text,
            scope: draft.scope,
            paused: false,
            ...origin,
            createdAt: at,
            updatedAt: at,
          } satisfies DirectorLesson
        })

        const saveLesson = Effect.fn('DirectorService.saveLesson')(function* (
          draft: DirectorLessonDraft & { readonly paused?: boolean | undefined },
          id?: DirectorLessonId,
          origin?: Pick<DirectorLesson, 'directorRunId'>,
        ) {
          const existing =
            id === undefined ? yield* newLesson(draft, origin) : (yield* lessonsNow).find(lesson => lesson.id === id)
          if (!existing) return yield* lessonNotFound()
          const lesson: DirectorLesson = {
            ...existing,
            text: draft.text,
            scope: draft.scope,
            paused: draft.paused ?? existing.paused,
            ...origin,
            updatedAt: yield* now,
          }
          yield* store.saveDirectorLesson(lesson).pipe(Effect.mapError(lessonFailure))
          return lesson
        })

        const approve = Effect.fn('DirectorService.approve')(function* (
          proposalId: DirectorProposalId,
          message: string | null,
          {
            draft,
            approvedBy = 'user',
          }: { readonly draft?: DirectorLessonDraft; readonly approvedBy?: DirectorApproval } = {},
        ) {
          const lesson = draft ? yield* newLesson(draft, { proposalId }) : undefined
          const proposal = yield* store
            .approveDirectorProposal({ proposalId, approvedBy, message, approvedAt: yield* now, lesson })
            .pipe(Effect.mapError(lesson ? lessonFailure : storeFailure))
          // An earlier approval may have sent another text.
          if (proposal.status !== 'sent' || proposal.sentMessage !== message) return yield* movedOn()
          return proposal
        })

        const dismiss = Effect.fn('DirectorService.dismiss')(function* (proposalId: DirectorProposalId) {
          return yield* store
            .dismissDirectorProposal({ proposalId, dismissedAt: yield* now })
            .pipe(Effect.mapError(storeFailure))
        })

        const liveCaller = Effect.fn('DirectorService.liveCaller')(function* (caller: DelegationCallerScope) {
          const snapshot = yield* store.readTaskSnapshot(caller.taskId, RUN_SCAN).pipe(Effect.mapError(storeFailure))
          const project = yield* store.getProject(snapshot.task.projectId).pipe(Effect.mapError(storeFailure))
          const run = snapshot.runs.find(item => item.id === caller.runId)
          if (!project.project.isDirector || !run || !LIVE_CALLER_STATUSES.includes(run.status))
            return yield* new DirectorError({ code: 'caller-not-active', message: 'This run is not active.' })
        })

        /** A chat's own words can ask for a message, so a check never sends one. */
        const orderedByUser = Effect.fn('DirectorService.orderedByUser')(function* (caller: DelegationCallerScope) {
          yield* liveCaller(caller)
          if (isDirectorOwnRun(caller.runId))
            return yield* new DirectorError({
              code: 'order-required',
              message:
                'The user did not start this run with a message. Only the user can order this. For a chat, use director_propose.',
            })
        })

        const findChat = Effect.fn('DirectorService.findChat')(function* (chatId: string) {
          const settings = yield* settingsNow
          const taskId = chatId.trim()
          if (taskId === '') return yield* chatNotFound()
          const [facts] = yield* store
            .listDirectorChats({ projectIds: settings.projectIds, taskId: taskId as TaskId })
            .pipe(Effect.mapError(storeFailure))
          if (!facts) return yield* chatNotFound()
          return facts
        })

        const toolContext = Effect.fn('DirectorService.toolContext')(function* (caller: DelegationCallerScope) {
          yield* liveCaller(caller)
          const { settings, waiting, lessons } = yield* readDirectorOverview(store)
          const names = yield* projectNames(settings.projectIds)
          return {
            mode: settings.mode,
            instructions: settings.instructions,
            projects: [...names].map(([id, name]) => ({ id, name })),
            waiting: waiting.map(toolProposal),
            lessons: lessons.map(({ id, paused, scope, text }) => ({
              id,
              scope:
                scope._tag === 'everywhere'
                  ? 'everywhere'
                  : scope._tag === 'project'
                    ? `project ${scope.projectId}`
                    : `chat ${scope.taskId}`,
              text,
              ...(paused ? { paused } : {}),
            })),
          }
        })

        const toolChats = Effect.fn('DirectorService.toolChats')(function* (
          caller: DelegationCallerScope,
          all: boolean,
        ) {
          yield* liveCaller(caller)
          const settings = yield* settingsNow
          const { at, chats } = yield* recentChats(settings)
          const names = yield* projectNames(settings.projectIds)
          const shown = all ? chats : stoppedChats(chats, at, settings.idleMinutes)
          return {
            items: shown.map((facts: DirectorChatFacts) => {
              const skip = directorSkip(facts, at, settings.idleMinutes)
              return {
                chat: facts.taskId,
                title: facts.title,
                project: names.get(facts.projectId) ?? '',
                projectId: facts.projectId,
                link: chatLink(facts.title, facts),
                lastRun: facts.runStatus,
                stoppedAt: facts.stoppedAt,
                ...(skip ? { skip } : {}),
              }
            }),
          }
        })

        const toolRead = Effect.fn('DirectorService.toolRead')(function* (
          caller: DelegationCallerScope,
          query: { readonly chat: string; readonly limit: number; readonly before?: number | undefined },
        ) {
          yield* liveCaller(caller)
          const facts = yield* findChat(query.chat)
          const [snapshot, { messages, before }, lessons, names] = yield* Effect.all([
            store.readTaskSnapshot(facts.taskId, RUN_SCAN).pipe(Effect.mapError(storeFailure)),
            readTranscript(store, facts.conversationId, query).pipe(Effect.mapError(storeFailure)),
            lessonsNow,
            projectNames([facts.projectId]),
          ])
          const failure = snapshot.runs.find(run => run.id === facts.runId)?.failure
          return {
            chat: facts.taskId,
            title: facts.title,
            project: names.get(facts.projectId) ?? '',
            link: chatLink(facts.title, facts),
            activity: chatActivity(snapshot, facts.conversationId),
            messages: messages.map(boundedMessage).map(({ role, from, text, truncated }) => ({
              role,
              ...(from !== undefined ? { from } : {}),
              text,
              ...(truncated ? { truncated } : {}),
            })),
            ...(before !== undefined ? { before } : {}),
            ...(facts.runStatus === 'failed' && failure ? { failure } : {}),
            lessons: lessonsForChat(lessons, facts).map(({ id, text }) => ({ id, text })),
          }
        })

        const findStoppedChat = Effect.fn('DirectorService.findStoppedChat')(function* (chat: string) {
          const facts = yield* findChat(chat)
          const skip = directorSkip(facts, yield* Clock.currentTimeMillis)
          const reason = skip && NOT_STOPPED[skip]
          if (reason)
            return yield* new DirectorError({ code: 'chat-not-stopped', message: `Nothing was sent. ${reason}` })
          return facts
        })

        const createProposal = Effect.fn('DirectorService.createProposal')(function* (
          caller: DelegationCallerScope,
          facts: DirectorChatFacts,
          input: {
            readonly outcome: DirectorOutcome
            readonly reason: string
            readonly message: string | null
            readonly lesson?: string | undefined
            readonly lessonId?: DirectorLessonId | undefined
          },
        ) {
          const { messages } = yield* readTranscript(store, facts.conversationId, { limit: EXCERPT_SCAN }).pipe(
            Effect.mapError(storeFailure),
          )
          const excerpt = messages
            .findLast(message => message.role === 'agent')
            ?.text.trim()
            .slice(-DIRECTOR_EXCERPT_MAX_CHARS)
            .trim()
          const key = yield* ids.derivedKey(`${caller.runId}:${facts.conversationId}:${facts.runId}`)
          return yield* store
            .createDirectorProposal({
              id: `proposal-${key}` as DirectorProposalId,
              taskId: facts.taskId,
              conversationId: facts.conversationId,
              afterRunId: facts.runId,
              ...input,
              ...(excerpt ? { excerpt } : {}),
              directorRunId: caller.runId,
              createdAt: yield* now,
            })
            .pipe(
              Effect.mapError(error =>
                error.code === 'admission-conflict'
                  ? new DirectorError({
                      code: 'already-proposed',
                      message: 'That chat already has a proposal for its last turn.',
                    })
                  : storeFailure(error),
              ),
            )
        })

        const toolPropose = Effect.fn('DirectorService.toolPropose')(function* (
          caller: DelegationCallerScope,
          input: {
            readonly chat: string
            readonly outcome: DirectorOutcome
            readonly reason: string
            readonly message?: string | undefined
            readonly lesson?: string | undefined
          },
        ) {
          yield* liveCaller(caller)
          if (isDirectorLearnRun(caller.runId))
            return yield* new DirectorError({
              code: 'order-required',
              message: 'This turn only looks for habits. Leave the chats as they are.',
            })
          const facts = yield* findStoppedChat(input.chat)
          const settings = yield* settingsNow
          const lesson = (yield* lessonsNow).find(item => item.id === input.lesson)
          const proposal = yield* createProposal(caller, facts, {
            outcome: input.outcome,
            reason: input.reason,
            message: input.message ?? null,
            ...(lesson ? { lesson: lesson.text, lessonId: lesson.id } : {}),
          })
          const at = yield* Clock.currentTimeMillis
          // In a turn the user started, sending takes their order.
          if (!isDirectorCheckRun(caller.runId) || !sendsByItself(settings, facts, proposal, at))
            return toolProposal(proposal)
          return toolProposal(yield* approve(proposal.id, proposal.message, { approvedBy: 'director' }))
        })

        const toolSend = Effect.fn('DirectorService.toolSend')(function* (
          caller: DelegationCallerScope,
          input: {
            readonly chat: string
            readonly message?: string | undefined
            readonly reason?: string | undefined
          },
        ) {
          yield* orderedByUser(caller)
          const message = input.message ?? null
          const facts = yield* findStoppedChat(input.chat)
          const [covering] = yield* store
            .listDirectorProposals({
              waitingOnly: false,
              limit: 1,
              turn: { conversationId: facts.conversationId, afterRunId: facts.runId },
            })
            .pipe(Effect.mapError(storeFailure))
          if (covering?.status === 'sent') return yield* movedOn()
          const proposal =
            covering ??
            (yield* createProposal(caller, facts, {
              outcome: message === null ? 'retry' : 'message',
              reason: input.reason ?? ORDER_REASON,
              message,
            }))
          return toolProposal(yield* approve(proposal.id, message))
        })

        const toolDismiss = Effect.fn('DirectorService.toolDismiss')(function* (
          caller: DelegationCallerScope,
          proposalId: string,
        ) {
          yield* orderedByUser(caller)
          return toolProposal(yield* dismiss(proposalId as DirectorProposalId))
        })

        const toolLesson = Effect.fn('DirectorService.toolLesson')(function* (
          caller: DelegationCallerScope,
          input: {
            readonly lesson?: string | undefined
            readonly text: string
            readonly scope: DirectorLessonScope['_tag']
            readonly project?: string | undefined
            readonly chat?: string | undefined
          },
        ) {
          yield* orderedByUser(caller)
          const scope = yield* Effect.gen(function* () {
            if (input.scope === 'everywhere') return { _tag: 'everywhere' as const }
            if (input.scope === 'chat')
              return { _tag: 'chat' as const, taskId: (yield* findChat(input.chat ?? '')).taskId }
            const projectId = (yield* settingsNow).projectIds.find(id => id === input.project)
            if (projectId === undefined)
              return yield* new DirectorError({
                code: 'invalid-request',
                message: 'Give the id of a project Director follows. director_context lists them.',
              })
            return { _tag: 'project' as const, projectId }
          })
          return yield* saveLesson({ text: input.text, scope }, input.lesson as DirectorLessonId | undefined, {
            directorRunId: caller.runId,
          })
        })

        const toolForgetLesson = Effect.fn('DirectorService.toolForgetLesson')(function* (
          caller: DelegationCallerScope,
          lessonId: string,
        ) {
          yield* orderedByUser(caller)
          const lesson = (yield* lessonsNow).find(item => item.id === lessonId)
          if (!lesson) return yield* lessonNotFound()
          yield* store.deleteDirectorLesson(lesson.id).pipe(Effect.mapError(storeFailure))
        })

        const learning = makeDirectorLearning({
          store,
          ids,
          storeFailure,
          lessonFailure,
          liveCaller,
          projectNames,
          newLesson: draft => newLesson(draft),
          startTurn,
        })

        return DirectorService.of({
          saveSettings: settings =>
            Effect.flatMap(Clock.currentTimeMillis, at =>
              store.saveDirectorSettings({ settings, schedule: directorCheckSchedule(settings, at) }),
            ).pipe(Effect.mapError(storeFailure)),
          openChat,
          checkNow,
          findScheduledCheck,
          scheduledCheck,
          approve: (proposalId, message, draft) => approve(proposalId, message, draft ? { draft } : {}),
          dismiss,
          saveLesson: (draft, id) => saveLesson(draft, id),
          deleteLesson: id => store.deleteDirectorLesson(id).pipe(Effect.mapError(storeFailure)),
          toolContext,
          toolChats,
          toolRead,
          toolPropose,
          toolSend,
          toolDismiss,
          toolLesson,
          toolForgetLesson,
          automations: makeDirectorAutomations({
            store,
            ids,
            timeZone: options.timeZone,
            loadConnections: options.loadConnections,
            liveCaller,
            orderedByUser,
          }),
          learning: { ...learning, learn: checking.withPermit(learning.learn) },
        })
      }),
    )
}
