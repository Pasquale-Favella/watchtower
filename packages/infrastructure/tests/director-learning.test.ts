import { readDirectorLearning, readDirectorOverview } from '@watchtower/core/application/commands/director-service'
import { describe, expect, it } from '@watchtower/test-support/effect'
import * as Effect from 'effect/Effect'
import * as TestClock from 'effect/testing/TestClock'

import { harness, learning } from './fixtures/execution-harness.js'

type Harness = Effect.Success<typeof harness>

const everywhere = { _tag: 'everywhere' as const }

/** The user writes in a chat that is there, and its agent answers. */
const say = (h: Harness, chat: string, run: string, prompt: string) =>
  Effect.gen(function* () {
    yield* h.start({ run, task: `t-${chat}`, conversation: `c-${chat}`, checkout: 'co-1', prompt })
    yield* h.nextSubmitted
    yield* h.complete(run, 'Done.')
    yield* TestClock.adjust('1 minute')
  })

const twoChats = Effect.gen(function* () {
  const h = yield* harness
  yield* h.stoppedChat('1', 'Done.')
  yield* h.stoppedChat('2', 'Done.')
  yield* say(h, '1', 'r-1b', 'you forgot the type check')
  yield* say(h, '2', 'r-2b', 'run the type check too')
  yield* h.director.saveSettings(learning)
  return h
})

const learn = (h: Harness) =>
  Effect.gen(function* () {
    expect(yield* h.director.learning.learn).toMatchObject({ _tag: 'started' })
    const run = yield* h.nextSubmitted
    return { ...run, caller: yield* h.callerOf(run.runId) }
  })

describe('Director learning', () => {
  it.effect('starts no agent without a project, or before two chats have something new', () =>
    Effect.scoped(
      Effect.gen(function* () {
        const h = yield* harness
        expect(yield* h.director.learning.learn).toEqual({ _tag: 'noAgent' })
        yield* h.director.saveSettings({ ...learning, projectIds: [] })
        expect(yield* h.director.learning.learn).toEqual({ _tag: 'noProjects' })
        yield* h.director.saveSettings(learning)
        yield* h.stoppedChat('1', 'Done.')
        expect(yield* h.director.learning.learn).toEqual({ _tag: 'nothingNew' })
        expect(yield* readDirectorLearning(h.store)).toEqual({ reading: null, suggestions: [] })
      }),
    ),
  )

  it.effect('reads only what the user wrote', () =>
    Effect.scoped(
      Effect.gen(function* () {
        const h = yield* twoChats
        yield* say(h, '1', 'automation-run-1', 'Nightly report')
        const check = yield* h.check
        yield* h.director.toolPropose(check.caller, {
          chat: 't-1',
          outcome: 'message',
          reason: 'It waits.',
          message: 'Director wrote this.',
        })
        yield* h.complete(check.runId, 'Proposed.')
        const [waiting] = (yield* readDirectorOverview(h.store)).waiting
        yield* h.director.approve(waiting!.id, 'Director wrote this.')
        yield* h.execution.wakeQueuedFollowUps()
        yield* h.complete((yield* h.nextSubmitted).runId, 'Done.')

        const run = yield* learn(h)
        expect(run.prompt).toContain('Read all 4 messages, from 2 chats')
        const { items } = yield* h.director.learning.toolMessages(run.caller, undefined)
        expect(items.map(item => item.text)).toEqual([
          'run the type check too',
          'you forgot the type check',
          'Fix it',
          'Fix it',
        ])
        expect(yield* h.director.learning.toolMessages(run.caller, items[2]!.id)).toMatchObject({
          items: [{ id: items[3]!.id, title: 'Chat 1', project: 'p-1' }],
        })
        yield* h.complete(run.runId, 'Nothing.')
      }),
    ),
  )

  it.effect('makes a lesson only of a suggestion the user approves, and never asks again for a rejected one', () =>
    Effect.scoped(
      Effect.gen(function* () {
        const h = yield* twoChats
        const old = yield* h.director.saveLesson({ text: 'Run the tests.', scope: everywhere })
        const run = yield* learn(h)
        expect(run.prompt).toContain(`\`${old.id}\` (everywhere) Run the tests.`)
        const { items } = yield* h.director.learning.toolMessages(run.caller, undefined)
        const said = items.slice(0, 2).map(item => item.id)
        const save = yield* Effect.flip(h.director.toolLesson(run.caller, { text: 'Go on.', scope: 'everywhere' }))
        expect(save.code).toBe('order-required')
        const propose = h.director.toolPropose(run.caller, { chat: 't-1', outcome: 'message', reason: 'It waits.' })
        expect((yield* Effect.flip(propose)).code).toBe('order-required')
        const suggest = h.director.learning.toolSuggest(run.caller, {
          habits: [
            { text: 'Run the tests and the type check.', messages: said, similar: old.id },
            { text: 'Fix it.', messages: items.slice(2).map(item => item.id), project: 'p-1' },
            { text: 'run the tests', messages: said },
            { text: 'Said once.', messages: [said[0]!, said[0]!] },
          ],
          alreadyRejected: 1,
        })
        expect(yield* suggest).toEqual({ waiting: 2, leftOut: { saved: 1, rejected: 1, unproven: 1 } })
        expect((yield* Effect.flip(suggest)).code).toBe('order-required')
        yield* h.complete(run.runId, 'Two suggestions.')

        const { reading, suggestions } = yield* readDirectorLearning(h.store)
        expect(reading).toMatchObject({ status: 'finished', projects: 1, chats: 2, messages: 4 })
        expect(suggestions).toMatchObject([
          { text: 'Run the tests and the type check.', similarTo: old.id, chats: 2 },
          { text: 'Fix it.', scope: { _tag: 'project', projectId: 'p-1' }, quote: { text: 'Fix it' } },
        ])
        expect((yield* h.store.listDirectorLessons()).map(lesson => lesson.text)).toEqual(['Run the tests.'])
        expect(yield* h.director.learning.learn).toEqual({ _tag: 'answerFirst' })

        const [first, second] = suggestions
        const inOneProject = {
          text: 'Run every check.',
          scope: { _tag: 'project' as const, projectId: 'p-1' as never },
        }
        const narrower = yield* Effect.flip(h.director.learning.approve(first!.id, inOneProject, old.id))
        expect(narrower.code).toBe('invalid-request')
        const approve = h.director.learning.approve(first!.id, { text: 'Run every check.', scope: everywhere }, old.id)
        yield* approve
        yield* approve
        yield* h.director.learning.reject([second!.id])
        expect(yield* h.store.listDirectorLessons()).toMatchObject([{ id: old.id, text: 'Run every check.' }])
        const late = yield* Effect.flip(h.director.learning.approve(second!.id, second!))
        expect(late.code).toBe('invalid-request')
        expect((yield* readDirectorLearning(h.store)).suggestions).toEqual([])

        expect(yield* h.director.learning.learn).toEqual({ _tag: 'nothingNew' })
        yield* say(h, '1', 'r-1c', 'fix it')
        yield* say(h, '2', 'r-2c', 'fix it now')
        const next = yield* learn(h)
        expect(next.prompt).toContain('- (project `p-1`) Fix it.')
        const fresh = yield* h.director.learning.toolMessages(next.caller, undefined)
        expect(fresh.items.map(item => item.text)).toEqual(['fix it now', 'fix it'])
        const again = yield* h.director.learning.toolSuggest(next.caller, {
          habits: [{ text: 'fix it', messages: fresh.items.map(item => item.id), project: 'p-1' }],
        })
        expect(again).toEqual({ waiting: 0, leftOut: { saved: 0, rejected: 1, unproven: 0 } })
        yield* h.complete(next.runId, 'Nothing new.')
      }),
    ),
  )

  it.effect('reads the same messages again when the agent ended without an answer', () =>
    Effect.scoped(
      Effect.gen(function* () {
        const h = yield* twoChats
        const run = yield* learn(h)
        expect((yield* readDirectorLearning(h.store)).reading?.status).toBe('reading')
        expect(yield* h.director.learning.learn).toEqual({ _tag: 'busy' })
        yield* h.fail(run.runId)
        expect((yield* readDirectorLearning(h.store)).reading?.status).toBe('failed')
        const next = yield* learn(h)
        expect((yield* h.director.learning.toolMessages(next.caller, undefined)).items).toHaveLength(4)
        const user = yield* Effect.flip(h.director.learning.toolMessages(run.caller, undefined))
        expect(user.code).toBe('caller-not-active')
        yield* h.complete(next.runId, 'Nothing.')
      }),
    ),
  )
})
