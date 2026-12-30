import type { DirectorLesson } from '@watchtower/shared/schemas/director'
import type { DirectorUserMessage } from '@watchtower/shared/schemas/director-learning'
import { describe, expect, it } from 'vitest'

import { type FoundHabit, habitsWorthAsking } from '../src/domain/director/habits.js'

const everywhere = { _tag: 'everywhere' as const }
const inProject = (projectId: string) => ({ _tag: 'project' as const, projectId: projectId as never })
const message = (id: number, chat: string, text: string, project = 'p-1'): DirectorUserMessage => ({
  id,
  projectId: project as never,
  taskId: `t-${chat}` as never,
  conversationId: `c-${chat}` as never,
  chatTitle: `Chat ${chat}`,
  text,
})
const messages = [
  message(4, 'b', 'you forgot\n the type check'),
  message(3, 'a', 'Run the type check too, and then tell me that it is done.'),
  message(2, 'a', 'type check?'),
  message(1, 'c', 'type check please', 'p-2'),
]
const lesson = (id: string, text: string, change: Partial<DirectorLesson> = {}): DirectorLesson => ({
  id: id as never,
  text,
  scope: everywhere,
  paused: false,
  createdAt: '2026-12-30T10:00:00Z',
  updatedAt: '2026-12-30T10:00:00Z',
  ...change,
})
const habit = (change: Partial<FoundHabit> = {}): FoundHabit => ({
  text: 'Run the type check.',
  scope: everywhere,
  messages: [4, 3],
  ...change,
})
const ask = (
  found: ReadonlyArray<FoundHabit>,
  known: Partial<Pick<Parameters<typeof habitsWorthAsking>[1], 'lessons' | 'rejected'>> = {},
) => habitsWorthAsking(found, { messages, lessons: [], rejected: [], ...known })
const none = { saved: 0, rejected: 0, unproven: 0 }

describe('habitsWorthAsking', () => {
  it('shows the exact words of the user and the chat they come from', () => {
    expect(ask([habit({ quote: 'you forgot the type check' })])).toEqual({
      habits: [
        {
          text: 'Run the type check.',
          scope: everywhere,
          chats: 2,
          quote: {
            text: 'you forgot the type check',
            projectId: 'p-1',
            taskId: 't-b',
            conversationId: 'c-b',
            chatTitle: 'Chat b',
          },
        },
      ],
      leftOut: none,
    })
  })

  it('replaces a quote the user never wrote with a message they did', () => {
    const { habits } = ask([habit({ messages: [4, 3, 2], quote: 'always run every check' })])
    expect(habits[0]?.quote.text).toBe('type check?')
  })

  it.each([
    ['one chat', habit({ messages: [3, 2] })],
    ['messages that do not exist', habit({ messages: [98, 99] })],
    ['another project', habit({ scope: inProject('p-1'), messages: [3, 1] })],
  ])('leaves out a habit proved by %s', (_, found) => {
    expect(ask([found])).toEqual({ habits: [], leftOut: { ...none, unproven: 1 } })
  })

  it('leaves out what a lesson says, paused or not, whatever its case and punctuation', () => {
    const lessons = [lesson('l-1', 'run the TYPE check', { paused: true })]
    expect(ask([habit()], { lessons })).toEqual({ habits: [], leftOut: { ...none, saved: 1 } })
  })

  it('leaves out a rejected rule, also for one of the projects it covered', () => {
    const rejected = [{ text: 'Run the type check', scope: everywhere }]
    const found = [habit(), habit({ scope: inProject('p-1') })]
    expect(ask(found, { rejected })).toEqual({ habits: [], leftOut: { ...none, rejected: 2 } })
  })

  it('asks when the same rule would apply in more places, next to the lesson it widens', () => {
    const lessons = [lesson('l-1', 'Run the type check.', { scope: inProject('p-1') })]
    expect(ask([habit()], { lessons }).habits).toMatchObject([{ scope: everywhere, similarTo: 'l-1' }])
  })

  it('asks once for a rule found twice', () => {
    expect(ask([habit(), habit({ text: 'run the type check' })]).habits).toHaveLength(1)
  })

  it.each([
    ['Write it in C++.', 'Write it in C#.'],
    ['की', 'कि'],
  ])('tells %s from %s', (text, other) => {
    expect(ask([habit({ text })], { rejected: [{ text: other, scope: everywhere }] }).habits).toHaveLength(1)
  })

  it('keeps the wider of two equal rules, in any order', () => {
    const [wide, narrow] = [habit(), habit({ scope: inProject('p-1') })]
    for (const found of [
      [wide, narrow],
      [narrow, wide],
    ])
      expect(ask(found).habits.map(({ scope }) => scope)).toEqual([everywhere])
  })

  it('gives the wider rule the place of the narrower one', () => {
    const found = [habit({ scope: inProject('p-1') }), habit({ text: 'Add a screenshot.' }), habit()]
    expect(ask(found).habits.map(({ text }) => text)).toEqual(['Run the type check.', 'Add a screenshot.'])
  })

  it('does not compare with a lesson of another project', () => {
    const lessons = [lesson('l-1', 'Run the type check.', { scope: inProject('p-2') })]
    const found = habit({ scope: inProject('p-1'), similarTo: 'l-1' })
    expect(ask([found], { lessons }).habits[0]).not.toHaveProperty('similarTo')
  })

  it('names the lesson that shares most of its words, or the one Director named', () => {
    const lessons = [lesson('l-1', 'Write in English.'), lesson('l-2', 'Run the type check first.')]
    expect(ask([habit()], { lessons }).habits[0]?.similarTo).toBe('l-2')
    expect(ask([habit({ similarTo: 'l-1' })], { lessons }).habits[0]?.similarTo).toBe('l-1')
    expect(ask([habit({ text: 'Always add a screenshot.' })], { lessons }).habits[0]?.similarTo).toBeUndefined()
  })
})
