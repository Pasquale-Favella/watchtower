import type { AgentRequest } from '../schemas/execution.js'

/** Null when the agent could not use the answer. */
export function validatedQuestionAnswer(
  question: AgentRequest['questions'][number],
  answer: string | readonly string[] | undefined,
): string | string[] | null {
  if (answer === undefined || Array.isArray(answer) !== question.multiSelect) return null
  const values = typeof answer === 'string' ? [answer] : [...answer]
  if (values.length === 0 || values.some(value => value.trim().length === 0)) return null
  if (new Set(values).size !== values.length) return null
  const customAllowed = question.options.length === 0 || question.allowCustomAnswer === true
  if (!customAllowed && values.some(value => !question.options.some(option => option.id === value))) return null
  return question.multiSelect ? values : (values[0] ?? null)
}
