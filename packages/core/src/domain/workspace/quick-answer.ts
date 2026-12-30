import type { AgentRequest } from '@watchtower/shared/schemas/execution'

/** What the orb's panel can show whole. */
const APPROVAL_MAX_CHARS = 360
const APPROVAL_MAX_LINES = 6
const QUESTION_MAX_CHARS = 280
const OPTIONS_MAX = 4
const OPTION_MAX_CHARS = 60

const fits = (text: string, chars: number) => text.length <= chars && text.split('\n').length <= APPROVAL_MAX_LINES

function approvalFits({ prompt, tool }: AgentRequest): boolean {
  // A file change is judged by its diff, and arguments of an app or a delegation are not in the request.
  if (tool?.changes?.length || tool?.category === 'fileWrite') return false
  const shown = [prompt, tool?.command, tool?.description, tool?.url, tool?.cwd, ...(tool?.paths ?? [])]
  return fits(shown.filter(Boolean).join('\n'), APPROVAL_MAX_CHARS)
}

function questionFits({ questions }: AgentRequest): boolean {
  const [question, ...others] = questions
  if (!question || others.length > 0 || question.multiSelect || question.isSecret) return false
  return (
    fits(question.prompt, QUESTION_MAX_CHARS) &&
    question.options.length <= OPTIONS_MAX &&
    question.options.every(option => option.label.length <= OPTION_MAX_CHARS && !option.description)
  )
}

/** False sends the user to the chat: nobody approves what they could not read in full. */
export const canAnswerQuickly = (request: AgentRequest): boolean =>
  request.kind === 'approval' ? approvalFits(request) : questionFits(request)
