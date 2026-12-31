import { requestDescription } from '@watchtower/shared/lib/request-text'
import type { AgentRequest } from '@watchtower/shared/schemas/execution'

/** What the orb's panel can show whole. */
const APPROVAL_MAX_CHARS = 360
const QUESTION_MAX_CHARS = 700
const MAX_LINES = 6
const OPTIONS_MAX = 4
const LABEL_MAX_CHARS = 60

/** Invisible or reordering characters can make a text read as another one. */
const DECEPTIVE = /[^\P{C}\n\t]|[\p{Zl}\p{Zp}]/u

function fits(texts: ReadonlyArray<string | undefined>, chars: number): boolean {
  // An agent often repeats its prompt as the description, and the panel shows it once.
  const shown = [...new Set(texts.filter(Boolean))].join('\n')
  return shown.length <= chars && !DECEPTIVE.test(shown)
}

const fewLines = (text: string) => text.split('\n').length <= MAX_LINES

const labelsFit = (options: ReadonlyArray<{ readonly label: string }>) =>
  options.length <= OPTIONS_MAX &&
  options.every(({ label }) => label.length <= LABEL_MAX_CHARS && !DECEPTIVE.test(label))

/** The other tools name what they do and leave out its arguments, so only the chat can show them. */
function showsWhatItDoes({ tool }: AgentRequest): boolean {
  if (tool?.partial || tool?.changes?.length) return false
  switch (tool?.category) {
    case 'command':
      return Boolean(tool.command?.trim())
    case 'fileRead':
      return Boolean(tool.paths?.length)
    case 'web':
      return Boolean(tool.url)
    default:
      return false
  }
}

function approvalFits(request: AgentRequest): boolean {
  const { prompt, tool, options = [] } = request
  const shown = [prompt, tool?.command, requestDescription(request), tool?.url, tool?.cwd, ...(tool?.paths ?? [])]
  return (
    showsWhatItDoes(request) &&
    options.length > 0 &&
    labelsFit(options) &&
    fits(shown, APPROVAL_MAX_CHARS) &&
    fewLines(prompt) &&
    fewLines(tool?.command ?? '')
  )
}

function questionFits({ prompt, questions }: AgentRequest): boolean {
  const [question, ...others] = questions
  if (!question || others.length > 0 || question.multiSelect || question.isSecret) return false
  const details = question.options.map(option => option.description)
  return (
    labelsFit(question.options) &&
    fits([prompt.trim(), question.header, question.prompt.trim(), ...details], QUESTION_MAX_CHARS)
  )
}

/** False sends the user to the chat: nobody approves what they could not read in full. */
export const canAnswerQuickly = (request: AgentRequest): boolean =>
  request.kind === 'approval' ? approvalFits(request) : questionFits(request)
