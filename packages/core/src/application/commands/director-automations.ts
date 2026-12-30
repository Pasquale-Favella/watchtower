import { cronProblem } from '@watchtower/shared/cron-expression'
import { dateInWords, timingInWords, upcomingTimes } from '@watchtower/shared/schedule-words'
import {
  AUTOMATION_NAME_MAX_CHARS,
  type AutomationDraft,
  type AutomationError,
  type AutomationView,
} from '@watchtower/shared/schemas/automation'
import { DirectorError, directorUnavailable } from '@watchtower/shared/schemas/director'
import type {
  DirectorToolAutomation,
  DirectorToolAutomationInput,
  DirectorToolAutomations,
  DirectorToolSchedule,
} from '@watchtower/shared/schemas/director-tools'
import { type AgentChoice, DEFAULT_AGENT_ACCESS_MODE } from '@watchtower/shared/schemas/execution'
import type { ScheduleId, ScheduleTiming } from '@watchtower/shared/schemas/schedule'
import type { ProjectId } from '@watchtower/shared/schemas/workspace'
import * as Clock from 'effect/Clock'
import * as DateTime from 'effect/DateTime'
import * as Effect from 'effect/Effect'
import * as Option from 'effect/Option'

import {
  type OpenTargetConnection,
  type OpenTargetProject,
  resolveOpenTargetProject,
  resolveOpenTargetRun,
} from '../../domain/chats/open-target.js'
import type { IdGenerator } from '../../ports/id-generator.js'
import type { WorkspaceStore } from '../../ports/workspace-store.js'
import { draftOf, makeAutomationCommands } from './automation-commands.js'
import type { DelegationCallerScope } from './delegation-service.js'
import { listOpenTargetProjects } from './project-scan.js'

const NEXT_STARTS = 3
const LISTED_PROMPT_CHARS = 200

export interface DirectorAutomationsOptions {
  readonly store: WorkspaceStore['Service']
  readonly ids: IdGenerator['Service']
  readonly timeZone: () => string
  readonly loadConnections: () => Effect.Effect<ReadonlyArray<OpenTargetConnection>>
  /** Any turn of Director may read. */
  readonly liveCaller: (caller: DelegationCallerScope) => Effect.Effect<unknown, DirectorError>
  /** Only a turn the user started may write: another chat's text must not be able to schedule work. */
  readonly orderedByUser: (caller: DelegationCallerScope) => Effect.Effect<unknown, DirectorError>
}

const invalid = (message: string) => new DirectorError({ code: 'invalid-request', message })

const automationFailure = ({ code, message }: AutomationError): DirectorError => {
  switch (code) {
    case 'not-found':
      return new DirectorError({
        code: 'not-found',
        message: 'That automation no longer exists. director_automations lists them.',
      })
    case 'unavailable':
      return directorUnavailable()
    default:
      return invalid(message)
  }
}

export const makeDirectorAutomations = (options: DirectorAutomationsOptions) => {
  const { store, ids, timeZone, liveCaller, orderedByUser } = options
  const commands = makeAutomationCommands(options)
  /** An agent that starts by itself needs a project to work in. */
  const allProjects = listOpenTargetProjects(store).pipe(
    Effect.map(projects => projects.filter(project => !project.isScratch)),
    Effect.mapError(directorUnavailable),
  )

  const readTiming = Effect.fn('DirectorAutomations.readTiming')(function* (schedule: DirectorToolSchedule) {
    if (schedule.everyMinutes !== undefined)
      return { _tag: 'interval', minutes: schedule.everyMinutes } satisfies ScheduleTiming
    if (schedule.at !== undefined) {
      const at = DateTime.makeZoned(schedule.at, { timeZone: timeZone(), adjustForTimeZone: true })
      // A day past the end of its month would move into the next one.
      if (Option.isNone(at) || DateTime.formatIsoDate(at.value) !== schedule.at.slice(0, 10))
        return yield* invalid('That date does not exist.')
      return { _tag: 'once', at: DateTime.toEpochMillis(at.value) } satisfies ScheduleTiming
    }
    const expression = schedule.cron ?? ''
    const problem = cronProblem(expression)
    if (problem)
      return yield* invalid(`${problem.message}${problem.suggestion ? ` Try \`${problem.suggestion}\`.` : ''}`)
    return { _tag: 'cron', expression } satisfies ScheduleTiming
  })

  const toolView = (
    view: AutomationView,
    context: {
      readonly now: number
      readonly projects: ReadonlyArray<OpenTargetProject>
      readonly connections: ReadonlyArray<OpenTargetConnection>
    },
  ): DirectorToolAutomation => {
    const zone = timeZone()
    const project = context.projects.find(item => item.id === view.projectId)
    const { agent, enabled, lastRun, nextDueAt, timing } = view
    // An interval counts from its next start, not from now.
    const starts =
      nextDueAt === null
        ? []
        : [nextDueAt, ...upcomingTimes(timing, { now: nextDueAt, timeZone: zone }, NEXT_STARTS - 1)]
    return {
      automation: view.id,
      name: view.name,
      project: project?.name ?? 'Removed project',
      prompt: view.prompt,
      schedule: timingInWords(timing, zone),
      destination: view.destination,
      paused: !enabled,
      nextStarts: starts.map(at => dateInWords(at, zone)),
      agent: context.connections.find(item => item.id === agent.connectionId)?.label ?? agent.connectionId,
      ...(agent.modelId ? { model: agent.modelId } : {}),
      ...(lastRun ? { lastStart: lastRun.agentRunStatus ?? lastRun.reason ?? lastRun.status } : {}),
    }
  }

  const contextNow = Effect.gen(function* () {
    return {
      now: yield* Clock.currentTimeMillis,
      projects: yield* allProjects,
      connections: yield* options.loadConnections(),
    }
  })

  const list = Effect.fn('DirectorAutomations.list')(function* (caller: DelegationCallerScope, id: string | undefined) {
    yield* liveCaller(caller)
    const context = yield* contextNow
    const views = yield* commands.list.pipe(Effect.mapError(automationFailure))
    const items = views
      .filter(view => id === undefined || view.id === id)
      .map(view => toolView(view, context))
      .map(view =>
        id === undefined && view.prompt.length > LISTED_PROMPT_CHARS
          ? { ...view, prompt: `${view.prompt.slice(0, LISTED_PROMPT_CHARS)}…` }
          : view,
      )
    return {
      now: dateInWords(context.now, timeZone()),
      timeZone: timeZone(),
      projects: context.projects.filter(project => !project.archivedAt).map(project => project.name),
      items,
    } satisfies DirectorToolAutomations
  })

  const chooseAgent = Effect.fn('DirectorAutomations.chooseAgent')(function* (
    current: AgentChoice | null,
    { connection, model, effort }: DirectorToolAutomationInput,
  ) {
    if (!current) return yield* invalid('Director has no agent yet. The user picks one in its settings.')
    if (connection === undefined && model === undefined && effort === undefined) return current
    const choice = resolveOpenTargetRun({
      connections: yield* options.loadConnections(),
      opener: current,
      requested: { connection, model, effort },
    })
    if (choice.outcome === 'refused') return yield* invalid(choice.message)
    const { connectionId, driverId, modelId, modeId, configValues } = choice
    return { connectionId, driverId, modelId, modeId, configValues } satisfies AgentChoice
  })

  const save = Effect.fn('DirectorAutomations.save')(function* (
    caller: DelegationCallerScope,
    input: DirectorToolAutomationInput,
  ) {
    yield* orderedByUser(caller)
    const existing =
      input.automation === undefined
        ? null
        : yield* commands.find(input.automation as ScheduleId).pipe(Effect.mapError(automationFailure))
    const before = existing && draftOf(existing)
    const timing = input.schedule ? yield* readTiming(input.schedule) : before?.timing
    const prompt = input.prompt ?? before?.prompt
    if (!timing || prompt === undefined)
      return yield* invalid('A new automation needs `name`, `prompt`, `project` and `schedule`.')
    let projectId = before?.projectId
    if (input.project !== undefined) {
      const choice = resolveOpenTargetProject({
        projects: yield* allProjects,
        openerProjectId: '',
        requested: input.project,
      })
      if (choice.outcome === 'refused') return yield* invalid(choice.message)
      projectId = choice.project.id as ProjectId
    }
    if (projectId === undefined)
      return yield* invalid('Give the `project` it works in. Ask the user if you cannot tell.')
    const settings = yield* store.readDirectorSettings().pipe(Effect.mapError(directorUnavailable))
    const name = input.name ?? before?.name ?? prompt.slice(0, AUTOMATION_NAME_MAX_CHARS).trim()
    const draft: AutomationDraft = {
      name,
      prompt,
      projectId,
      agent: yield* chooseAgent(before?.agent ?? settings.agent, input),
      accessMode: before?.accessMode ?? DEFAULT_AGENT_ACCESS_MODE,
      destination: input.destination ?? before?.destination ?? 'newChat',
      timing,
    }
    const saved = yield* commands
      .save(draft, {
        ...(existing
          ? { id: existing.id }
          : {
              newId:
                `automation-${yield* ids.derivedKey(`${caller.runId}:automation:${JSON.stringify([name, projectId, prompt, timing])}`)}` as ScheduleId,
            }),
        directorRunId: caller.runId,
      })
      .pipe(Effect.mapError(automationFailure))
    return toolView(saved, yield* contextNow)
  })

  const pause = Effect.fn('DirectorAutomations.pause')(function* (
    caller: DelegationCallerScope,
    id: string,
    paused: boolean,
  ) {
    yield* orderedByUser(caller)
    const saved = yield* commands
      .setEnabled(id as ScheduleId, !paused, caller.runId)
      .pipe(Effect.mapError(automationFailure))
    return toolView(saved, yield* contextNow)
  })

  const remove = Effect.fn('DirectorAutomations.remove')(function* (caller: DelegationCallerScope, id: string) {
    yield* orderedByUser(caller)
    const { id: found } = yield* commands.find(id as ScheduleId).pipe(Effect.mapError(automationFailure))
    yield* commands.remove(found).pipe(Effect.mapError(automationFailure))
  })

  return { list, save, pause, remove }
}

export type DirectorAutomations = ReturnType<typeof makeDirectorAutomations>
