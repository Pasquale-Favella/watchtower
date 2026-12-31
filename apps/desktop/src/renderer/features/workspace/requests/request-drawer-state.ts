import type { AgentRequest } from '@watchtower/shared/schemas/execution'
import type { TaskId } from '@watchtower/shared/schemas/workspace'
import type { WorkspacePendingRuntimeRequest } from '@watchtower/shared/schemas/workspace-store'

import { validatedQuestionAnswer } from '@/renderer/platform/lib/agent-request-answers.js'

import type { WorkspaceRequest } from '../lib.js'

export const PENDING_REQUEST_PAGE_SIZE = 50

/** The drawer and the composer read the same page, so they share one query. */
export const firstPendingRequest = (taskId: TaskId): WorkspaceRequest<'workspace:listPendingRuntimeRequests'> => ({
  taskId,
  afterSequence: 0,
  limit: PENDING_REQUEST_PAGE_SIZE,
})

type Question = AgentRequest['questions'][number]

export type QuestionAnswers = Readonly<Record<string, string | readonly string[]>>

export function isQuestionAnswered(question: Question, answer: QuestionAnswers[string] | undefined): boolean {
  return validatedQuestionAnswer(question, answer) !== null
}

/** Single-select replaces the answer, multi-select toggles it. */
export function chooseQuestionOption(question: Question, answers: QuestionAnswers, optionId: string): QuestionAnswers {
  if (!question.options.some(option => option.id === optionId)) return answers
  if (!question.multiSelect) return { ...answers, [question.id]: optionId }
  const current = answers[question.id]
  const values = Array.isArray(current) ? current : []
  return {
    ...answers,
    [question.id]: values.includes(optionId) ? values.filter(id => id !== optionId) : [...values, optionId],
  }
}

export function questionCustomAnswer(question: Question, answers: QuestionAnswers): string {
  const answer = answers[question.id]
  const values = typeof answer === 'string' ? [answer] : (answer ?? [])
  return values.find(value => !question.options.some(option => option.id === value)) ?? ''
}

export function setQuestionCustomAnswer(question: Question, answers: QuestionAnswers, text: string): QuestionAnswers {
  if (question.options.length > 0 && question.allowCustomAnswer !== true) return answers
  if (!question.multiSelect) return { ...answers, [question.id]: text }
  const previous = answers[question.id]
  const selections = Array.isArray(previous)
    ? previous.filter(value => question.options.some(option => option.id === value))
    : []
  return { ...answers, [question.id]: text.trim().length > 0 ? [...selections, text] : selections }
}

export interface QuestionDraft {
  readonly answers: QuestionAnswers
  readonly index: number
}

export interface QuestionProgress {
  readonly question: Question | null
  /** Clamped to the question list. */
  readonly index: number
  readonly total: number
  readonly isLast: boolean
  /** The shown question is answered. */
  readonly canAdvance: boolean
  readonly complete: boolean
}

export function questionProgress(
  questions: readonly Question[],
  answers: QuestionAnswers,
  index: number,
): QuestionProgress {
  const total = questions.length
  const clamped = total === 0 ? 0 : Math.min(Math.max(index, 0), total - 1)
  const question = questions[clamped] ?? null
  return {
    question,
    index: clamped,
    total,
    isLast: clamped >= total - 1,
    canAdvance: question !== null && isQuestionAnswered(question, answers[question.id]),
    complete: total > 0 && questions.every(item => isQuestionAnswered(item, answers[item.id])),
  }
}

/** Digits 1 to 9, unless a modifier is held. */
export function digitShortcutIndex(
  event: { readonly key: string; readonly metaKey: boolean; readonly ctrlKey: boolean; readonly altKey: boolean },
  optionCount: number,
): number | null {
  if (event.metaKey || event.ctrlKey || event.altKey) return null
  if (!/^[1-9]$/.test(event.key)) return null
  const index = Number(event.key) - 1
  return index < optionCount ? index : null
}

/** Answerable requests first, oldest first, so the drawer always shows what blocks the agent. */
export function orderRequestsForDrawer<T extends Pick<WorkspacePendingRuntimeRequest, 'sequence'>>(
  items: readonly T[],
  isCurrent: (item: T) => boolean,
): { readonly active: T | null; readonly waiting: readonly T[]; readonly stale: readonly T[] } {
  const ordered = [...items].sort((a, b) => a.sequence - b.sequence)
  const current = ordered.filter(isCurrent)
  return {
    active: current[0] ?? null,
    waiting: current.slice(1),
    stale: ordered.filter(item => !isCurrent(item)),
  }
}
