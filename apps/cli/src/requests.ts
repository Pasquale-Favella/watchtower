import { approvalDecision, eligibleApprovalOptions } from '@watchtower/shared/lib/approval-decision'
import { validatedQuestionAnswer } from '@watchtower/shared/lib/question-answer'
import type { AgentRequest, AgentRequestDecision } from '@watchtower/shared/schemas/execution'
import * as Prompt from 'effect/cli/Prompt'
import * as Effect from 'effect/Effect'
import * as Redacted from 'effect/Redacted'

import { type Chat, displayId } from './chats.js'
import { newCommandId } from './command-id.js'
import { commandName } from './command-name.js'
import { CliFailure } from './failure.js'
import { plainText } from './plain-text.js'
import { printActivity } from './terminal.js'
import { WorkspaceClient } from './workspace-client.js'

type Question = AgentRequest['questions'][number]

const REQUEST_PAGE_LIMIT = 50

/** The exact action an approval allows, as the agent reported it. */
export const requestSummary = (request: AgentRequest): string => {
  const { command, cwd, paths, url, description } = request.tool ?? {}
  const details = [command, cwd && `in ${cwd}`, paths?.join(', '), url, description].filter(
    detail => detail && !request.prompt.includes(detail),
  )
  return plainText([request.prompt, ...details].join('\n  '))
}

/** The narrowest option of that kind: never one that also allows later requests. */
export function simpleDecision(request: AgentRequest, answer: 'approve' | 'deny'): AgentRequestDecision | null {
  if (request.kind !== 'approval') return null
  if (!request.options) return { kind: answer }
  const kind = answer === 'approve' ? 'allow' : 'deny'
  const option = eligibleApprovalOptions(request).find(
    candidate => candidate.kind === kind && (candidate.scope === undefined || candidate.scope === 'once'),
  )
  return option ? approvalDecision(request, option) : null
}

const askApproval = Effect.fnUntraced(function* (request: AgentRequest) {
  // The prompt starts on the first choice, so a stray Enter must not grant more than this action.
  const isNarrow = (option: { readonly scope?: string | undefined }) =>
    option.scope === undefined || option.scope === 'once'
  const options = eligibleApprovalOptions(request)
  const offered = [...options.filter(isNarrow), ...options.filter(option => !isNarrow(option))].flatMap(option => {
    const decision = approvalDecision(request, option)
    return decision ? [{ title: plainText(option.label), value: decision }] : []
  })
  const choices: ReadonlyArray<Prompt.SelectChoice<AgentRequestDecision>> =
    offered.length > 0
      ? offered
      : [
          { title: 'Allow once', value: { kind: 'approve' } },
          { title: 'Deny', value: { kind: 'deny' } },
        ]
  return yield* Prompt.run(Prompt.Select({ message: requestSummary(request), choices }))
})

const askText = (question: Question) =>
  question.isSecret
    ? Effect.map(Prompt.run(Prompt.Password({ message: plainText(question.prompt) })), Redacted.value)
    : Prompt.run(Prompt.String({ message: plainText(question.prompt) }))

const askQuestion = Effect.fnUntraced(function* (question: Question) {
  if (question.options.length === 0) return yield* askText(question)
  const choices = question.options.map(option => ({
    title: plainText(option.label),
    value: option.id,
    ...(option.description ? { description: plainText(option.description) } : {}),
  }))
  if (question.multiSelect)
    return yield* Prompt.run(Prompt.MultiSelect({ message: plainText(question.prompt), choices, min: 1 }))
  if (!question.allowCustomAnswer)
    return yield* Prompt.run(Prompt.Select({ message: plainText(question.prompt), choices }))
  const chosen = yield* Prompt.run(
    Prompt.Select<string | null>({
      message: plainText(question.prompt),
      choices: [...choices, { title: 'Something else', value: null }],
    }),
  )
  return chosen ?? (yield* askText(question))
})

export const askDecision = Effect.fn('Requests.ask')(function* (request: AgentRequest) {
  if (request.kind === 'approval') return yield* askApproval(request)
  const answers: Record<string, string | ReadonlyArray<string>> = {}
  for (const question of request.questions) {
    let answer = validatedQuestionAnswer(question, yield* askQuestion(question))
    while (answer === null) {
      yield* printActivity('An answer is needed.')
      answer = validatedQuestionAnswer(question, yield* askQuestion(question))
    }
    answers[question.id] = answer
  }
  return { kind: 'answers', answers } satisfies AgentRequestDecision
})

export const respond = Effect.fn('Requests.respond')(function* (request: AgentRequest, decision: AgentRequestDecision) {
  const client = yield* WorkspaceClient
  yield* client['workspace:respond']({
    commandId: yield* newCommandId,
    runId: request.runId,
    generation: request.generation,
    requestId: request.requestId,
    decision,
  })
})

/** Oldest first. */
export const pendingRequests = Effect.fn('Requests.pending')(function* (chat: Chat) {
  const client = yield* WorkspaceClient
  const { items } = yield* client['workspace:listPendingRuntimeRequests']({
    taskId: chat.id,
    afterSequence: 0,
    limit: REQUEST_PAGE_LIMIT,
  })
  return items.filter(item => item.runId === chat.latest?.run.id).map(item => item.request)
})

/** Answers the one approval a chat waits for. With several, a script could allow the wrong one. */
export const answerApproval = Effect.fn('Requests.answerApproval')(function* (chat: Chat, answer: 'approve' | 'deny') {
  const [request, ...others] = yield* pendingRequests(chat)
  if (!request) return yield* CliFailure.failed('This chat is not waiting for you.')
  const decision = others.length === 0 ? simpleDecision(request, answer) : null
  if (!decision)
    return yield* new CliFailure({
      message: `This chat needs a choice this command cannot make. Answer it with "${yield* commandName} watch ${displayId(chat.id)}".`,
      exit: 'needsInput',
    })
  yield* respond(request, decision)
  return request
})
