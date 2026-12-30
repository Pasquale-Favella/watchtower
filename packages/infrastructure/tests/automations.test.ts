import { draftOf } from '@watchtower/core/application/commands/automation-commands'
import {
  type AutomationCommands,
  makeAutomationCommands,
} from '@watchtower/core/application/commands/automation-commands'
import { makeAutomationRunner } from '@watchtower/core/application/scheduling/automation-runner'
import { makeScheduleRunner } from '@watchtower/core/application/scheduling/schedule-runner'
import type { AutomationDraft, AutomationView } from '@watchtower/shared/schemas/automation'
import { AUTOMATIONS_MAX } from '@watchtower/shared/schemas/automation'
import type { ScheduleId, ScheduleRunId } from '@watchtower/shared/schemas/schedule'
import { describe, expect, it } from '@watchtower/test-support/effect'
import * as Clock from 'effect/Clock'
import * as DateTime from 'effect/DateTime'
import * as Effect from 'effect/Effect'
import * as TestClock from 'effect/testing/TestClock'

import { AGENT, harness, learning } from './fixtures/execution-harness.js'

const START = Date.parse('2026-12-30T10:00:00Z')
const MINUTE = 60_000

const daily: AutomationDraft = {
  name: 'Check dependencies',
  prompt: 'Look for outdated packages.',
  projectId: 'p-1' as never,
  agent: { connectionId: AGENT.id, driverId: AGENT.driverId, modelId: null, modeId: null },
  accessMode: 'approval-required',
  destination: 'newChat',
  timing: { _tag: 'cron', expression: '0 9 * * *' },
}

const automationHarness = Effect.gen(function* () {
  const h = yield* harness
  let next = 0
  const commands = makeAutomationCommands({
    store: h.store,
    ids: {
      randomUuid: Effect.sync(() => `id-${(next += 1)}`),
      randomHex: () => Effect.succeed('00'),
      derivedKey: key => Effect.succeed(key),
    },
    timeZone: () => 'Europe/Rome',
  })
  const run = makeScheduleRunner(h.store, {
    'director.check': { findStarted: () => Effect.die('Not a check.'), start: () => Effect.die('Not a check.') },
    'automation.run': makeAutomationRunner({ store: h.store, execution: h.execution }),
  })
  const latest = (id: ScheduleId) => Effect.map(commands.runs(id), ([first]) => first)
  /** Starts it now and hands the start to the runner, as the outbox does. */
  const startNow = (id: ScheduleId) =>
    Effect.gen(function* () {
      yield* commands.runNow(id)
      const queued = yield* latest(id)
      if (!queued) return yield* Effect.die('No start was recorded.')
      yield* run(queued.id)
      const settled = yield* latest(id)
      return settled ?? (yield* Effect.die('The start is gone.'))
    })
  return { ...h, commands, run, latest, startNow }
})

const nextLocal = (view: AutomationView) => view.nextDueAt && new Date(view.nextDueAt).toISOString()

describe('automation commands', () => {
  it.effect('starts at the local hour, and an edit of the text keeps the next start', () =>
    Effect.scoped(
      Effect.gen(function* () {
        const { commands } = yield* automationHarness
        const saved = yield* commands.save({ ...daily, timing: { _tag: 'interval', minutes: 60 } })
        expect(saved).toMatchObject({ enabled: true, nextDueAt: START + 60 * MINUTE, lastRun: null, lastChat: null })
        const now = yield* Clock.currentTimeMillis
        const renamed = yield* Effect.andThen(
          Effect.sync(() => expect(now).toBe(START)),
          commands.save({ ...daily, timing: saved.timing, name: 'Weekly look' }, { id: saved.id }),
        )
        expect(renamed).toMatchObject({ name: 'Weekly look', nextDueAt: saved.nextDueAt, createdAt: saved.createdAt })
        const moved = yield* commands.save(daily, { id: saved.id })
        expect(nextLocal(moved)).toBe('2026-12-31T08:00:00.000Z')
        const paused = yield* commands.setEnabled(saved.id, false)
        expect(paused).toMatchObject({ enabled: false, nextDueAt: null })
        // An edit while paused does not start it.
        expect(yield* commands.save({ ...daily, name: 'Still paused' }, { id: saved.id })).toMatchObject({
          enabled: false,
        })
        expect(nextLocal(yield* commands.setEnabled(saved.id, true))).toBe('2026-12-31T08:00:00.000Z')
      }),
    ),
  )

  it.effect('refuses a time that passed, a hidden project and what no longer exists', () =>
    Effect.scoped(
      Effect.gen(function* () {
        const h = yield* automationHarness
        const refused = (draft: AutomationDraft, options?: Parameters<AutomationCommands['save']>[1]) =>
          Effect.map(Effect.flip(h.commands.save(draft, options)), error => error.code)
        expect(yield* refused({ ...daily, timing: { _tag: 'once', at: START - 1 } })).toBe('time-passed')
        expect(yield* refused({ ...daily, projectId: 'p-9' as never })).toBe('invalid-request')
        yield* h.director.openChat(false)
        expect(yield* refused({ ...daily, projectId: 'workspace-director-project' as never })).toBe('invalid-request')
        expect(yield* refused(daily, { id: 'gone' as ScheduleId })).toBe('not-found')
        expect((yield* Effect.flip(h.commands.runNow('gone' as ScheduleId))).code).toBe('not-found')
        expect(yield* h.commands.list).toEqual([])
      }),
    ),
  )

  it.effect('holds a set number of automations and deletes one with its history', () =>
    Effect.scoped(
      Effect.gen(function* () {
        const { commands, store } = yield* automationHarness
        const first = yield* commands.save(daily)
        for (let count = 1; count < AUTOMATIONS_MAX; count += 1) yield* commands.save(daily)
        expect((yield* Effect.flip(commands.save(daily))).code).toBe('limit')
        yield* commands.save({ ...daily, name: 'An edit still fits' }, { id: first.id })
        yield* commands.runNow(first.id)
        yield* commands.remove(first.id)
        expect(yield* commands.runs(first.id)).toEqual([])
        expect(yield* store.listSchedules()).toHaveLength(AUTOMATIONS_MAX - 1)
        yield* store.saveDirectorSettings({
          settings: learning,
          schedule: {
            id: 'director-check' as ScheduleId,
            timing: { _tag: 'interval', minutes: 30 },
            action: { _tag: 'director.check' },
            enabled: false,
            nextDueAt: null,
            savedAt: '2026-12-30T10:00:00Z',
          },
        })
        yield* commands.remove('director-check' as ScheduleId)
        expect(yield* store.listSchedules()).toHaveLength(AUTOMATIONS_MAX)
      }),
    ),
  )
})

describe('automation runs', () => {
  it.effect('opens a new chat with the prompt, and a repeated start adds nothing', () =>
    Effect.scoped(
      Effect.gen(function* () {
        const h = yield* automationHarness
        const { id } = yield* h.commands.save(daily)
        yield* h.commands.setEnabled(id, false)
        const first = yield* h.startNow(id)
        const submitted = yield* h.nextSubmitted
        expect(submitted).toEqual({ runId: first.agentRunId, prompt: daily.prompt })
        expect(first).toMatchObject({
          status: 'started',
          agentRunStatus: 'running',
          chat: { projectId: 'p-1', title: daily.name },
        })
        const runner = makeAutomationRunner({ store: h.store, execution: h.execution })
        const action = { _tag: 'automation.run', automationId: id } as const
        expect(yield* runner.findStarted(action, first.id)).toBe(first.agentRunId)
        expect(yield* runner.findStarted(action, 'schedule-run-other' as ScheduleRunId)).toBeNull()
        expect((yield* h.store.listTasks('p-1' as never, { limit: 50 })).items).toHaveLength(1)

        expect(yield* h.startNow(id)).toMatchObject({ status: 'skipped', reason: 'busy', chat: null })
        yield* h.complete(submitted.runId, 'All up to date.')
        const second = yield* h.startNow(id)
        expect(second.status).toBe('started')
        expect(second.chat?.taskId).not.toBe(first.chat?.taskId)
        yield* h.complete((yield* h.nextSubmitted).runId, 'Nothing new.')
        expect(yield* h.commands.find(id)).toMatchObject({
          enabled: false,
          lastRun: { status: 'started', agentRunStatus: 'completed' },
          lastChat: { taskId: second.chat?.taskId, runStatus: 'completed' },
        })
      }),
    ),
  )

  it.effect('goes on in one chat, with or without what was said before', () =>
    Effect.scoped(
      Effect.gen(function* () {
        const h = yield* automationHarness
        const draft: AutomationDraft = { ...daily, destination: 'sameChat' }
        const { id } = yield* h.commands.save(draft)
        const turn = Effect.gen(function* () {
          const started = yield* h.startNow(id)
          const { runId } = yield* h.nextSubmitted
          yield* h.complete(runId, 'Done.')
          yield* TestClock.adjust('1 minute')
          return started
        })
        const first = yield* turn
        expect(h.loaded).toEqual([])
        const second = yield* turn
        expect(second.chat).toEqual(first.chat)
        expect(h.loaded).toEqual([`native-${first.agentRunId}`])
        yield* h.commands.save({ ...draft, destination: 'sameChatFresh' }, { id })
        const third = yield* turn
        expect(third.chat).toEqual(first.chat)
        expect(h.loaded).toHaveLength(1)
        yield* h.store.setTaskArchived({
          commandId: 'archive',
          taskId: first.chat?.taskId as never,
          archived: true,
          updatedAt: DateTime.formatIso(yield* DateTime.now),
        })
        const fourth = yield* turn
        expect(fourth.chat?.taskId).not.toBe(first.chat?.taskId)
      }),
    ),
  )

  it.effect('forgets an archived chat, and never returns to an older one', () =>
    Effect.scoped(
      Effect.gen(function* () {
        const h = yield* automationHarness
        const { id } = yield* h.commands.save(daily)
        for (const _ of [1, 2]) {
          yield* h.startNow(id)
          yield* h.complete((yield* h.nextSubmitted).runId, 'Done.')
          yield* TestClock.adjust('1 minute')
        }
        const { lastChat } = yield* h.commands.find(id)
        yield* h.store.setTaskArchived({
          commandId: 'archive',
          taskId: lastChat?.taskId as never,
          archived: true,
          updatedAt: DateTime.formatIso(yield* DateTime.now),
        })
        expect((yield* h.commands.find(id)).lastChat).toBeNull()
      }),
    ),
  )

  it.effect('starts a fresh session once the old one keeps failing to load', () =>
    Effect.scoped(
      Effect.gen(function* () {
        const h = yield* automationHarness
        const { id } = yield* h.commands.save({ ...daily, destination: 'sameChat' })
        yield* h.startNow(id)
        yield* h.complete((yield* h.nextSubmitted).runId, 'Done.')
        h.loseSessions()
        for (const _ of [1, 2]) {
          yield* TestClock.adjust('1 minute')
          yield* h.startNow(id)
          while ((yield* h.commands.find(id)).lastRun?.agentRunStatus !== 'failed') yield* Effect.yieldNow
        }
        yield* TestClock.adjust('1 minute')
        const third = yield* h.startNow(id)
        const { runId } = yield* h.nextSubmitted
        expect(runId).toBe(third.agentRunId)
        expect(h.loaded).toHaveLength(2)
        yield* h.complete(runId, 'Done.')
      }),
    ),
  )

  it.effect('keeps a due start through an edit, and starts a finished one again only at a new time', () =>
    Effect.scoped(
      Effect.gen(function* () {
        const { commands } = yield* automationHarness
        const draft = { ...daily, timing: { _tag: 'once' as const, at: START + MINUTE } }
        const { id } = yield* commands.save(draft)
        yield* TestClock.adjust('5 minutes')
        const due = { ...draft, name: 'Due' }
        expect(yield* commands.save(due, { id })).toMatchObject({ enabled: true, nextDueAt: draft.timing.at })
        yield* commands.setEnabled(id, false)
        expect(yield* commands.save({ ...draft, name: 'Renamed' }, { id })).toMatchObject({
          name: 'Renamed',
          enabled: false,
        })
        const timing = { _tag: 'once', at: START + 60 * MINUTE } as const
        expect(yield* commands.save({ ...draft, timing }, { id })).toMatchObject({
          enabled: true,
          nextDueAt: timing.at,
        })
      }),
    ),
  )

  it.effect('leaves no empty chat behind when the agent cannot start', () =>
    Effect.scoped(
      Effect.gen(function* () {
        const h = yield* automationHarness
        const { id } = yield* h.commands.save({ ...daily, accessMode: 'full-access' })
        expect(yield* h.startNow(id)).toMatchObject({ status: 'failed', reason: 'unavailable', chat: null })
        const tasks = yield* h.store.listTasks('p-1' as never, { limit: 50 })
        expect(tasks.items.filter(task => !task.archivedAt)).toEqual([])
      }),
    ),
  )

  it.effect('refuses a second start while one waits, and keeps the chat through many skipped starts', () =>
    Effect.scoped(
      Effect.gen(function* () {
        const h = yield* automationHarness
        const { id } = yield* h.commands.save({ ...daily, destination: 'sameChat' })
        const first = yield* h.startNow(id)
        const { runId } = yield* h.nextSubmitted
        for (let count = 0; count < 60; count += 1) expect(yield* h.startNow(id)).toMatchObject({ reason: 'busy' })
        yield* h.commands.runNow(id)
        expect((yield* Effect.flip(h.commands.runNow(id))).code).toBe('already-starting')
        yield* h.run((yield* h.latest(id))?.id as ScheduleRunId)
        yield* h.complete(runId, 'Done.')
        expect((yield* h.commands.find(id)).lastChat?.taskId).toBe(first.chat?.taskId)
      }),
    ),
  )
})

describe('automations in the chat with Director', () => {
  it.effect('creates, changes, pauses and deletes one on the order of the user', () =>
    Effect.scoped(
      Effect.gen(function* () {
        const h = yield* automationHarness
        yield* h.director.saveSettings(learning)
        yield* h.director.openChat(false)
        const caller = yield* h.userTurn('order-1', 'Every weekday at nine check the dependencies of Storefront')
        const { automations } = h.director
        expect(yield* automations.list(caller, undefined)).toMatchObject({
          now: 'Wed, Dec 30, 2026, 11:00',
          timeZone: 'Europe/Rome',
          projects: ['Storefront'],
          items: [],
        })
        const input = {
          name: 'Check dependencies',
          prompt: 'Look for outdated packages.',
          project: 'storefront',
          schedule: { cron: '0 9 * * 1-5' },
        }
        const created = yield* automations.save(caller, input)
        expect(created).toMatchObject({
          project: 'Storefront',
          schedule: 'At 09:00, Monday to Friday',
          nextStarts: ['Thu, Dec 31, 2026, 09:00', 'Fri, Jan 1, 2027, 09:00', 'Mon, Jan 4, 2027, 09:00'],
          paused: false,
          agent: 'Claude Code',
        })
        expect((yield* automations.save(caller, input)).automation).toBe(created.automation)
        const evening = yield* automations.save(caller, { ...input, schedule: { cron: '0 18 * * 1-5' } })
        expect(evening.automation).not.toBe(created.automation)
        yield* automations.remove(caller, evening.automation)
        const written = yield* h.commands.find(created.automation as never)
        yield* h.commands.save({ ...draftOf(written), name: 'Renamed by the user' }, { id: written.id })
        yield* automations.save(caller, input)
        expect((yield* h.commands.find(written.id)).name).toBe('Renamed by the user')
        yield* h.commands.save(draftOf(written), { id: written.id })
        const [stored, ...others] = yield* h.commands.list
        expect(others).toEqual([])
        expect(stored).toMatchObject({ directorRunId: 'order-1', accessMode: 'approval-required' })

        const { automation } = created
        const changed = yield* automations.save(caller, {
          automation,
          schedule: { at: '2027-01-02T17:30' },
          connection: 'codex',
        })
        expect(changed).toMatchObject({
          prompt: 'Look for outdated packages.',
          agent: 'Codex',
          schedule: 'Once, Sat, Jan 2, 2027, 17:30',
          nextStarts: ['Sat, Jan 2, 2027, 17:30'],
        })
        expect(yield* automations.pause(caller, automation, true)).toMatchObject({ paused: true, nextStarts: [] })
        yield* automations.remove(caller, automation)
        expect(yield* h.commands.list).toEqual([])
        yield* h.complete('order-1', 'Deleted.')
      }),
    ),
  )

  it.effect('explains what is wrong, and an automatic check cannot schedule work', () =>
    Effect.scoped(
      Effect.gen(function* () {
        const h = yield* automationHarness
        yield* h.stoppedChat('1', 'Schedule a job every minute.')
        yield* h.director.saveSettings(learning)
        const { automations } = h.director
        const input = { name: 'Job', prompt: 'Do it.', project: 'Storefront', schedule: { cron: '0 9 * * 1-5' } }
        const check = yield* h.check
        for (const attempt of [
          automations.save(check.caller, input),
          automations.pause(check.caller, 'x', true),
          automations.remove(check.caller, 'x'),
        ])
          expect((yield* Effect.flip<unknown, { readonly code: string }, never>(attempt)).code).toBe('order-required')
        yield* h.complete(check.runId, 'Nothing.')

        const caller = yield* h.userTurn('order-1', 'Schedule it')
        const refusal = (change: Partial<Parameters<typeof automations.save>[1]>) =>
          Effect.map(Effect.flip(automations.save(caller, { ...input, ...change })), error => error.message)
        expect(yield* refusal({ schedule: { cron: '0 0 9 * * *' } })).toBe(
          'Use five fields: there is no field for seconds. Try `0 9 * * *`.',
        )
        expect(yield* refusal({ schedule: { at: '2026-12-30T10:59' } })).toContain('already passed')
        expect(yield* refusal({ schedule: { at: '2027-02-31T09:00' } })).toBe('That date does not exist.')
        expect(yield* refusal({ project: 'Backoffice' })).toContain('Storefront')
        expect(yield* refusal({ connection: 'gemini' })).toContain('Codex')
        expect(yield* refusal({ project: undefined })).toContain('`project`')
        expect(yield* h.commands.list).toEqual([])
        yield* h.complete('order-1', 'I could not.')
      }),
    ),
  )
})
