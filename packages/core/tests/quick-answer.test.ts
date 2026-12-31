import type { AgentRequest } from '@watchtower/shared/schemas/execution'
import { describe, expect, it } from 'vitest'

import { canAnswerQuickly } from '../src/domain/workspace/quick-answer.js'

const approval = (extra: Partial<AgentRequest> = {}): AgentRequest => ({
  requestId: 'request',
  runId: 'run' as never,
  generation: 1,
  kind: 'approval',
  prompt: 'Run the migration?',
  options: [
    { id: 'once', label: 'Approve', kind: 'allow' },
    { id: 'deny', label: 'Decline', kind: 'deny' },
  ],
  questions: [],
  tool: { category: 'command', command: 'pnpm db:migrate' },
  ...extra,
})
const command = (text: string) => approval({ tool: { category: 'command', command: text } })
const question: AgentRequest['questions'][number] = {
  id: 'q',
  prompt: 'How many products should a page load?',
  header: 'Page size',
  multiSelect: false,
  allowCustomAnswer: true,
  options: [
    { id: '24', label: '24 products', description: 'Faster on slow phones, with one more tap to see the rest.' },
    { id: '48', label: '48 products', description: 'Fewer taps, and about twice the images on the first load.' },
  ],
}
const ask = (prompt: string, ...questions: AgentRequest['questions']) =>
  approval({ kind: 'question', prompt, options: undefined, tool: undefined, questions })

describe('approving from the orb', () => {
  it('allows only what the panel shows in full', () => {
    expect(canAnswerQuickly(approval())).toBe(true)
    expect(canAnswerQuickly(command('x'.repeat(400)))).toBe(false)
    expect(canAnswerQuickly(command(Array(9).fill('ls').join('\n')))).toBe(false)
    const prompt = 'Migrate the staging database. '.repeat(8)
    expect(canAnswerQuickly(approval({ prompt, tool: { ...approval().tool, description: prompt } }))).toBe(true)
  })

  it('sends a tool whose arguments are not in the request to the chat', () => {
    for (const category of ['mcp', 'subagent', 'delegation', 'other', 'search', 'fileWrite'] as const)
      expect(canAnswerQuickly(approval({ tool: { category, description: 'Use the database', paths: ['a'] } }))).toBe(
        false,
      )
    expect(canAnswerQuickly(approval({ tool: undefined }))).toBe(false)
    expect(canAnswerQuickly(approval({ tool: { category: 'command', cwd: '/repo' } }))).toBe(false)
    expect(canAnswerQuickly(approval({ tool: { category: 'fileRead' } }))).toBe(false)
    expect(canAnswerQuickly(approval({ tool: { category: 'web' } }))).toBe(false)
    expect(canAnswerQuickly(approval({ tool: { category: 'fileRead', paths: ['a.ts'] } }))).toBe(true)
    expect(canAnswerQuickly(approval({ tool: { category: 'web', url: 'https://example.com' } }))).toBe(true)
    expect(canAnswerQuickly(approval({ tool: { ...approval().tool, partial: true } }))).toBe(false)
    const changes = [{ path: 'a.ts', kind: 'update' as const }]
    expect(canAnswerQuickly(approval({ tool: { ...approval().tool, changes } }))).toBe(false)
  })

  it('counts once a description that the prompt already contains', () => {
    const description = 'Migrate the staging database. '.repeat(6).trim()
    const tool = { ...approval().tool, description }
    expect(canAnswerQuickly(approval({ prompt: `${description}\ntimeout: 1000`, tool }))).toBe(true)
  })

  it('refuses characters that hide or reorder text', () => {
    for (const hidden of ['\u202e', '\u2028', '\u200b', '\r', '\u001b'])
      expect(canAnswerQuickly(command(`ls ${hidden}rm`))).toBe(false)
    expect(canAnswerQuickly(command('ls\n\techo é 日本'))).toBe(true)
  })

  it('needs choices that fit a button', () => {
    expect(canAnswerQuickly(approval({ options: [] }))).toBe(false)
    expect(canAnswerQuickly(approval({ options: undefined }))).toBe(false)
    expect(canAnswerQuickly(approval({ options: [{ id: 'a', label: 'x'.repeat(61), kind: 'allow' }] }))).toBe(false)
  })
})

describe('answering a question from the orb', () => {
  it('takes one short question with the description of each choice', () => {
    expect(canAnswerQuickly(ask(question.prompt, question))).toBe(true)
    expect(canAnswerQuickly(ask('', { ...question, prompt: 'x'.repeat(700) }))).toBe(false)
  })

  it('counts the message around the question', () => {
    expect(canAnswerQuickly(ask('Drop the production database?', { ...question, prompt: 'Confirm' }))).toBe(true)
    expect(canAnswerQuickly(ask('x'.repeat(700), { ...question, prompt: 'Confirm' }))).toBe(false)
  })

  it('sends a secret, several choices and several questions to the chat', () => {
    expect(canAnswerQuickly(ask('', { ...question, isSecret: true }))).toBe(false)
    expect(canAnswerQuickly(ask('', { ...question, multiSelect: true }))).toBe(false)
    expect(canAnswerQuickly(ask('', question, { ...question, id: 'q2' }))).toBe(false)
    expect(canAnswerQuickly(ask(''))).toBe(false)
  })
})
