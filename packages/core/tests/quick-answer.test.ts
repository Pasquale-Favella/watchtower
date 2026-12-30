import type { AgentRequest } from '@watchtower/shared/schemas/execution'
import { describe, expect, it } from 'vitest'

import { canAnswerQuickly } from '../src/domain/workspace/quick-answer.js'

const approval = (extra: Partial<AgentRequest> = {}): AgentRequest => ({
  requestId: 'request',
  runId: 'run' as never,
  generation: 1,
  kind: 'approval',
  prompt: 'Run the migration?',
  questions: [],
  tool: { category: 'command', command: 'pnpm db:migrate' },
  ...extra,
})
const question = { id: 'q', prompt: 'How many?', multiSelect: false, options: [{ id: '24', label: '24' }] }
const ask = (...questions: AgentRequest['questions']) => approval({ kind: 'question', tool: undefined, questions })

describe('answering from the orb', () => {
  it('allows only what the panel shows in full', () => {
    expect(canAnswerQuickly(approval())).toBe(true)
    expect(canAnswerQuickly(approval({ tool: { command: 'x'.repeat(400) } }))).toBe(false)
    expect(canAnswerQuickly(approval({ tool: { command: Array(9).fill('ls').join('\n') } }))).toBe(false)
    expect(canAnswerQuickly(ask(question))).toBe(true)
    expect(canAnswerQuickly(ask({ ...question, prompt: 'x'.repeat(300) }))).toBe(false)
  })

  it('sends a file change, a secret and several questions to the chat', () => {
    expect(canAnswerQuickly(approval({ tool: { category: 'fileWrite', paths: ['a.ts'] } }))).toBe(false)
    expect(canAnswerQuickly(approval({ tool: { changes: [{ path: 'a.ts', kind: 'update' }] } }))).toBe(false)
    expect(canAnswerQuickly(ask({ ...question, isSecret: true }))).toBe(false)
    expect(canAnswerQuickly(ask({ ...question, multiSelect: true }))).toBe(false)
    expect(canAnswerQuickly(ask(question, { ...question, id: 'q2' }))).toBe(false)
    expect(canAnswerQuickly(ask())).toBe(false)
  })
})
