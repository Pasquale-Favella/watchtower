import type { AgentRequest, AgentRequestDecision, AgentRun } from '@watchtower/shared/schemas/execution'
import type { WorkspacePendingRuntimeRequest, WorkspaceRunContext } from '@watchtower/shared/schemas/workspace-store'

import type { WorkspaceResult } from '../lib.js'

type RequestResponseHistoryItem = WorkspaceResult<'workspace:listRequestResponses'>['items'][number]

export type ResponseDeliveryState = 'pending' | 'accepted' | 'failed' | 'uncertain'

/** Names the work an approval would authorize, when the driver supplied it. */
export function requestLabel(request: AgentRequest): string {
  if (request.kind === 'question') return request.questions.length > 1 ? 'Questions' : 'Question'

  switch (request.tool?.category) {
    case 'command':
      return 'Command approval'
    case 'fileRead':
      return 'File read approval'
    case 'fileWrite':
      return 'File change approval'
    case 'search':
      return 'Search approval'
    case 'web':
      return 'Web access approval'
    case 'subagent':
      return 'Subagent approval'
    case 'delegation':
      return 'Delegated task approval'
    case 'mcp':
      return 'App access approval'
    case 'other':
    case undefined:
      return 'Approval requested'
  }
}

export function requestResponseState(
  responses: ReadonlyArray<RequestResponseHistoryItem>,
  runId: string,
  generation: number,
  requestId: string,
): ResponseDeliveryState | 'resolved' | null {
  let latest: RequestResponseHistoryItem | undefined
  for (const response of responses) {
    if (
      response.runId === runId &&
      response.generation === generation &&
      response.requestId === requestId &&
      (!latest || response.position > latest.position)
    ) {
      latest = response
    }
  }
  return latest?.state ?? null
}

export function requestIsCurrent(
  request: WorkspacePendingRuntimeRequest,
  conversationId: string,
  runs: ReadonlyArray<AgentRun>,
  runContexts: ReadonlyArray<WorkspaceRunContext>,
): boolean {
  const run = runs.find(item => item.id === request.runId)
  const context = runContexts.find(item => item.runId === request.runId)
  return (
    run !== undefined &&
    context?.conversationId === conversationId &&
    run.generation === request.request.generation &&
    (run.status === 'running' || run.status === 'awaitingInput')
  )
}

export function questionAnswerLabels(
  question: AgentRequest['questions'][number],
  decision: AgentRequestDecision | undefined,
): readonly string[] {
  if (decision?.kind !== 'answers') return []
  const answer = decision.answers[question.id]
  if (answer === undefined) return []
  if (question.isSecret) return ['Hidden answer']
  const values = typeof answer === 'string' ? [answer] : answer
  return values.map(value => question.options.find(option => option.id === value)?.label ?? value)
}
