import {
  DIRECTOR_LEARN_RUN_PREFIX,
  DirectorError,
  type DirectorLesson,
  type DirectorLessonDraft,
  type DirectorLessonId,
  type DirectorSettings,
  lessonScopeCovers,
} from '@watchtower/shared/schemas/director'
import {
  DIRECTOR_HABIT_MIN_CHATS,
  type DirectorLearning,
  type DirectorLearnResult,
  type DirectorSuggestionId,
} from '@watchtower/shared/schemas/director-learning'
import type { DirectorToolMessages, DirectorToolSuggestInput } from '@watchtower/shared/schemas/director-tools'
import type { AgentRunStatus } from '@watchtower/shared/schemas/execution'
import type { AgentRunId, ProjectId } from '@watchtower/shared/schemas/workspace'
import type { WorkspaceStoreError } from '@watchtower/shared/schemas/workspace-store'
import * as DateTime from 'effect/DateTime'
import * as Effect from 'effect/Effect'

import { alreadySaid, type FoundHabit, habitsWorthAsking } from '../../domain/director/habits.js'
import { directorLearnPrompt } from '../../domain/director/learn-prompt.js'
import type { IdGenerator } from '../../ports/id-generator.js'
import type { WorkspaceStore } from '../../ports/workspace-store.js'
import type { DelegationCallerScope } from './delegation-service.js'

const TOOL_PAGE = 100
const NOTHING_LEFT_OUT = { saved: 0, rejected: 0, unproven: 0 }
const RUN_AT_WORK: ReadonlyArray<AgentRunStatus> = [
  'queued',
  'starting',
  'running',
  'awaitingInput',
  'interruptRequested',
]

const now = Effect.map(DateTime.now, DateTime.formatIso)

const notReading = () =>
  new DirectorError({
    code: 'order-required',
    message: 'This works only once, in a turn started by Learn from my chats.',
  })

/** Needs only the store, so showing the suggestions starts no execution owner. */
export const readLearning = Effect.fn('DirectorLearning.read')(function* (
  store: WorkspaceStore['Service'],
): Effect.fn.Return<DirectorLearning, WorkspaceStoreError> {
  const { reading, waiting } = yield* store.readDirectorLearning()
  const lessons = yield* store.listDirectorLessons()
  return {
    reading: reading && {
      status:
        reading.finishedAt !== null
          ? 'finished'
          : reading.runStatus !== null && RUN_AT_WORK.includes(reading.runStatus)
            ? 'reading'
            : 'failed',
      projects: reading.ranges.length,
      chats: reading.chats,
      messages: reading.messages,
      leftOut: reading.leftOut,
      startedAt: reading.startedAt,
    },
    // The user can have written the same lesson by hand since.
    suggestions: waiting
      .filter(suggestion => !alreadySaid(lessons, suggestion))
      .map(({ similarTo, ...suggestion }) => ({
        ...suggestion,
        ...(lessons.some(lesson => lesson.id === similarTo) ? { similarTo } : {}),
      })),
  }
})

export interface DirectorLearningOptions {
  readonly store: WorkspaceStore['Service']
  readonly ids: IdGenerator['Service']
  readonly storeFailure: (error: WorkspaceStoreError) => DirectorError
  readonly lessonFailure: (error: WorkspaceStoreError) => DirectorError
  readonly liveCaller: (caller: DelegationCallerScope) => Effect.Effect<unknown, DirectorError>
  readonly projectNames: (ids: Iterable<ProjectId>) => Effect.Effect<ReadonlyMap<ProjectId, string>, DirectorError>
  readonly newLesson: (draft: DirectorLessonDraft) => Effect.Effect<DirectorLesson>
  /** Starts a turn in Director's chat, or none while it works. */
  readonly startTurn: (turn: {
    readonly key: string
    readonly runId: AgentRunId
    readonly agent: NonNullable<DirectorSettings['agent']>
    readonly prompt: string
  }) => Effect.Effect<'started' | 'busy', DirectorError>
}

export type DirectorLearningCommands = ReturnType<typeof makeDirectorLearning>

export function makeDirectorLearning(options: DirectorLearningOptions) {
  const { store, ids, storeFailure, lessonFailure, liveCaller } = options

  const learn = Effect.fn('DirectorLearning.learn')(function* (): Effect.fn.Return<DirectorLearnResult, DirectorError> {
    const settings = yield* store.readDirectorSettings().pipe(Effect.mapError(storeFailure))
    if (!settings.agent) return { _tag: 'noAgent' }
    if (settings.projectIds.length === 0) return { _tag: 'noProjects' }
    const [{ suggestions }, { readUpTo, rejected }, lessons] = yield* Effect.all([
      readLearning(store),
      store.readDirectorLearning(),
      store.listDirectorLessons(),
    ]).pipe(Effect.mapError(storeFailure))
    if (suggestions.length > 0) return { _tag: 'answerFirst' }
    const from = settings.projectIds.map(projectId => ({
      projectId,
      after: readUpTo.find(read => read.projectId === projectId)?.upTo ?? 0,
    }))
    const messages = yield* store
      .listDirectorUserMessages({ ranges: from.map(range => ({ ...range, upTo: null })) })
      .pipe(Effect.mapError(storeFailure))
    const chats = new Set(messages.map(message => message.taskId)).size
    if (chats < DIRECTOR_HABIT_MIN_CHATS) return { _tag: 'nothingNew' }
    const names = yield* options.projectNames(settings.projectIds)
    const key = yield* ids.randomUuid
    const runId = `${DIRECTOR_LEARN_RUN_PREFIX}${key}` as AgentRunId
    // Before the start, so the agent's first call finds it.
    yield* store
      .startDirectorReading({
        runId,
        ranges: from.map(({ projectId, after }) => ({
          projectId,
          after,
          upTo: messages.find(message => message.projectId === projectId)?.id ?? after,
        })),
        chats,
        messages: messages.length,
        leftOut: NOTHING_LEFT_OUT,
        startedAt: yield* now,
        finishedAt: null,
      })
      .pipe(Effect.mapError(storeFailure))
    const started = yield* options.startTurn({
      key,
      runId,
      agent: settings.agent,
      prompt: directorLearnPrompt({ messages: messages.length, chats, projects: names, lessons, rejected }),
    })
    return started === 'busy' ? { _tag: 'busy' } : { _tag: 'started', chats }
  })

  const answer = (command: Parameters<typeof store.answerDirectorSuggestions>[0]) =>
    store.answerDirectorSuggestions(command)

  /** With `replaces`, that lesson keeps its id and its uses and gets the new rule. */
  const approve = Effect.fn('DirectorLearning.approve')(function* (
    suggestionId: DirectorSuggestionId,
    draft: DirectorLessonDraft,
    replaces?: DirectorLessonId,
  ) {
    const fresh = yield* options.newLesson(draft)
    const lessons = yield* store.listDirectorLessons().pipe(Effect.mapError(storeFailure))
    const replaced = lessons.find(lesson => lesson.id === replaces)
    if (replaces !== undefined && !replaced)
      return yield* new DirectorError({ code: 'not-found', message: 'That lesson no longer exists.' })
    if (replaced && !lessonScopeCovers(draft.scope, replaced.scope))
      return yield* new DirectorError({
        code: 'invalid-request',
        message: 'The new lesson applies in fewer places than the one it would replace.',
      })
    const lesson: DirectorLesson = replaced ? { ...fresh, id: replaced.id, createdAt: replaced.createdAt } : fresh
    yield* answer({ _tag: 'approve', suggestionId, lesson }).pipe(Effect.mapError(lessonFailure))
  })

  const reject = Effect.fn('DirectorLearning.reject')(function* (suggestionIds: ReadonlyArray<DirectorSuggestionId>) {
    yield* answer({ _tag: 'reject', suggestionIds }).pipe(Effect.mapError(storeFailure))
  })

  const currentReading = Effect.fn('DirectorLearning.currentReading')(function* (caller: DelegationCallerScope) {
    yield* liveCaller(caller)
    const reading = yield* store.getDirectorReading(caller.runId).pipe(Effect.mapError(storeFailure))
    if (!reading || reading.finishedAt !== null) return yield* notReading()
    const messages = yield* store
      .listDirectorUserMessages({ ranges: reading.ranges })
      .pipe(Effect.mapError(storeFailure))
    return { reading, messages }
  })

  const toolMessages = Effect.fn('DirectorLearning.toolMessages')(function* (
    caller: DelegationCallerScope,
    before: number | undefined,
  ): Effect.fn.Return<DirectorToolMessages, DirectorError> {
    const { messages } = yield* currentReading(caller)
    const rest = messages.filter(message => before === undefined || message.id < before)
    const page = rest.slice(0, TOOL_PAGE)
    const last = page.at(-1)
    return {
      items: page.map(({ id, taskId, projectId, chatTitle, text }) => ({
        id,
        chat: taskId,
        title: chatTitle,
        project: projectId,
        text,
      })),
      ...(last && rest.length > page.length ? { before: last.id } : {}),
    }
  })

  const toolSuggest = Effect.fn('DirectorLearning.toolSuggest')(function* (
    caller: DelegationCallerScope,
    input: DirectorToolSuggestInput,
  ) {
    const { reading, messages } = yield* currentReading(caller)
    const found: Array<FoundHabit> = []
    for (const { text, project, messages: said, quote, similar } of input.habits) {
      const range = reading.ranges.find(item => item.projectId === project)
      if (project !== undefined && !range)
        return yield* new DirectorError({
          code: 'invalid-request',
          message: 'Give a project id that comes with the messages, or omit it for a habit in all projects.',
        })
      found.push({
        text,
        scope: range ? { _tag: 'project', projectId: range.projectId } : { _tag: 'everywhere' },
        messages: said,
        quote,
        similarTo: similar,
      })
    }
    const [lessons, { rejected }] = yield* Effect.all([store.listDirectorLessons(), store.readDirectorLearning()]).pipe(
      Effect.mapError(storeFailure),
    )
    const { habits, leftOut } = habitsWorthAsking(found, { messages, lessons, rejected })
    const finishedAt = yield* now
    const suggestions = yield* Effect.forEach(habits, habit =>
      Effect.map(ids.randomUuid, key => ({
        ...habit,
        id: `suggestion-${key}` as DirectorSuggestionId,
        createdAt: finishedAt,
      })),
    )
    const total = {
      ...leftOut,
      saved: leftOut.saved + (input.alreadySaved ?? 0),
      rejected: leftOut.rejected + (input.alreadyRejected ?? 0),
    }
    yield* store
      .finishDirectorReading({ runId: caller.runId, suggestions, leftOut: total, finishedAt })
      .pipe(Effect.mapError(error => (error.code === 'invalid-transition' ? notReading() : storeFailure(error))))
    return { waiting: suggestions.length, leftOut: total }
  })

  return { learn: learn(), approve, reject, toolMessages, toolSuggest }
}
