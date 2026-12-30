import {
  type Automation,
  type AutomationDraft,
  AutomationError,
  AUTOMATIONS_MAX,
  automationUnavailable,
  type AutomationView,
} from '@watchtower/shared/schemas/automation'
import type { ScheduleId, ScheduleRunId } from '@watchtower/shared/schemas/schedule'
import { type AgentRunId, isHiddenProject, type ProjectId } from '@watchtower/shared/schemas/workspace'
import type { WorkspaceStoreError } from '@watchtower/shared/schemas/workspace-store'
import * as Clock from 'effect/Clock'
import * as DateTime from 'effect/DateTime'
import * as Effect from 'effect/Effect'

import { nextDueAt } from '../../domain/scheduling/due-schedule.js'
import type { IdGenerator } from '../../ports/id-generator.js'
import type { WorkspaceStore } from '../../ports/workspace-store.js'

export interface AutomationCommandsOptions {
  readonly store: Pick<
    WorkspaceStore['Service'],
    'listAutomations' | 'saveAutomation' | 'deleteAutomation' | 'startAutomation' | 'listAutomationRuns' | 'getProject'
  >
  readonly ids: IdGenerator['Service']
  readonly timeZone: () => string
}

export interface SaveAutomationOptions {
  /** Absent for a new one. */
  readonly id?: ScheduleId | undefined
  /** The id a new one gets. When it is already taken, the stored one is returned unchanged, so a retry is safe. */
  readonly newId?: ScheduleId | undefined
  /** Absent keeps it as it is; a new one starts enabled. */
  readonly enabled?: boolean | undefined
  readonly directorRunId?: AgentRunId | undefined
}

const notFound = () => new AutomationError({ code: 'not-found', message: 'That automation no longer exists.' })

const storeFailure = (error: WorkspaceStoreError): AutomationError =>
  error.code === 'not-found' ? notFound() : automationUnavailable()

/** Used by the Automations page and by Director's tools, so both follow the same rules. Needs only the store. */
export const makeAutomationCommands = ({ store, ids, timeZone }: AutomationCommandsOptions) => {
  const list = store.listAutomations().pipe(Effect.mapError(storeFailure))

  const find = Effect.fn('AutomationCommands.find')(function* (id: ScheduleId) {
    const found = (yield* list).find(automation => automation.id === id)
    return found ?? (yield* notFound())
  })

  const requireProject = Effect.fn('AutomationCommands.requireProject')(function* (projectId: ProjectId) {
    const missing = () => new AutomationError({ code: 'invalid-request', message: 'That project no longer exists.' })
    const { project } = yield* store
      .getProject(projectId)
      .pipe(Effect.mapError(error => (error.code === 'not-found' ? missing() : automationUnavailable())))
    if (isHiddenProject(project) || project.isScratch || project.archivedAt) return yield* missing()
  })

  const save = Effect.fn('AutomationCommands.save')(function* (
    draft: AutomationDraft,
    options: SaveAutomationOptions = {},
  ) {
    const existing = (yield* list).find(automation => automation.id === (options.id ?? options.newId))
    if (options.id !== undefined && !existing) return yield* notFound()
    if (options.id === undefined && existing) return existing
    if (existing?.projectId !== draft.projectId) yield* requireProject(draft.projectId)
    const now = yield* Clock.currentTimeMillis
    const { timing, ...content } = draft
    // One whose only time has passed has nothing left to pause: a new time starts it again, another edit does not.
    const finished = existing?.timing._tag === 'once' && !existing.enabled && existing.timing.at <= now
    const newTiming = JSON.stringify(existing?.timing) !== JSON.stringify(timing)
    const enabled = options.enabled ?? (finished ? newTiming : (existing?.enabled ?? true))
    // A start that is due but not claimed yet must survive an edit of the text.
    const due = !newTiming && existing?.enabled ? existing.nextDueAt : null
    const next = enabled ? (due ?? nextDueAt(timing, { from: now, now, timeZone: timeZone() })) : null
    if (enabled && next === null)
      return yield* new AutomationError({
        code: 'time-passed',
        message: 'That time has already passed. Pick a later one.',
      })
    const at = DateTime.formatIso(DateTime.makeUnsafe(now))
    const directorRunId = options.directorRunId ?? existing?.directorRunId
    const automation: Automation = {
      ...content,
      id: existing?.id ?? options.newId ?? (`automation-${yield* ids.randomUuid}` as ScheduleId),
      ...(directorRunId ? { directorRunId } : {}),
      createdAt: existing?.createdAt ?? at,
      updatedAt: at,
    }
    yield* store.saveAutomation({ automation, timing, enabled, nextDueAt: next }).pipe(
      Effect.mapError(error =>
        error.code === 'admission-conflict'
          ? new AutomationError({
              code: 'limit',
              message: `You already have ${AUTOMATIONS_MAX} automations. Delete one first.`,
            })
          : storeFailure(error),
      ),
    )
    return yield* find(automation.id)
  })

  const setEnabled = Effect.fn('AutomationCommands.setEnabled')(function* (
    id: ScheduleId,
    enabled: boolean,
    directorRunId?: AgentRunId,
  ) {
    return yield* save(draftOf(yield* find(id)), { id, enabled, directorRunId })
  })

  const remove = Effect.fn('AutomationCommands.remove')(function* (id: ScheduleId) {
    yield* store.deleteAutomation(id).pipe(Effect.mapError(storeFailure))
  })

  const runNow = Effect.fn('AutomationCommands.runNow')(function* (id: ScheduleId) {
    yield* store
      .startAutomation({
        automationId: id,
        runId: `schedule-run-${yield* ids.randomUuid}` as ScheduleRunId,
        startedAt: DateTime.formatIso(yield* DateTime.now),
      })
      .pipe(
        Effect.mapError(error =>
          error.code === 'admission-conflict'
            ? new AutomationError({ code: 'already-starting', message: 'It is already starting.' })
            : storeFailure(error),
        ),
      )
  })

  const runs = (id: ScheduleId) => store.listAutomationRuns(id).pipe(Effect.mapError(storeFailure))

  return { list, find, save, setEnabled, remove, runNow, runs }
}

export type AutomationCommands = ReturnType<typeof makeAutomationCommands>

export const draftOf = (view: AutomationView): AutomationDraft => {
  const { name, prompt, projectId, agent, accessMode, destination, timing } = view
  return { name, prompt, projectId, agent, accessMode, destination, timing }
}
