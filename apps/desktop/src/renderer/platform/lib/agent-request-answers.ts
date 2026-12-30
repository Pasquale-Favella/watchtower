import type { AgentRequest, AgentRequestDecision } from '@watchtower/shared/schemas/execution'

type ApprovalOption = NonNullable<AgentRequest['options']>[number]
export interface ApprovalAction {
  readonly option: ApprovalOption
  readonly decision: AgentRequestDecision
}

/** The remaining options sit behind a menu. */
export interface ApprovalActions {
  readonly approve: ApprovalAction | null
  readonly decline: ApprovalAction | null
  readonly more: readonly ApprovalAction[]
  /** Their response semantics are unknown, so they are listed but cannot be chosen. */
  readonly unavailable: readonly ApprovalOption[]
}

const isBroadScope = (option: ApprovalOption) => option.scope === 'session' || option.scope === 'project'

/** Prefers a single-use approval as primary. */
export function approvalActions(request: AgentRequest): ApprovalActions {
  const eligible = new Set(eligibleApprovalOptions(request).map(option => option.id))
  const actions: ApprovalAction[] = []
  const unavailable: ApprovalOption[] = []
  for (const option of request.options ?? []) {
    const decision = eligible.has(option.id) ? approvalDecision(request, option) : null
    if (decision) actions.push({ option, decision })
    else unavailable.push(option)
  }
  const approvals = actions.filter(action => action.decision.kind === 'approve')
  const approve = approvals.find(action => !isBroadScope(action.option)) ?? approvals[0] ?? null
  const decline = actions.find(action => action.decision.kind === 'deny') ?? null
  return {
    approve,
    decline,
    more: actions.filter(action => action !== approve && action !== decline),
    unavailable,
  }
}

export function approvalScopeLabel(scope: ApprovalOption['scope']): string {
  switch (scope) {
    case 'once':
      return 'One request only'
    case 'session':
      return 'For this session'
    case 'project':
      return 'For this project'
    case 'persistent':
    case undefined:
      return 'Scope set by agent'
  }
}

export function eligibleApprovalOptions(request: AgentRequest) {
  if (request.kind !== 'approval' || request.options === undefined) return []
  const denyOptions = request.options.filter(option => option.kind === 'deny')
  return request.options.filter(option => {
    if (option.decision !== undefined) return true
    if (option.kind === 'allow' && option.scope !== 'session' && option.scope !== 'project') return true
    return option.kind === 'deny' && denyOptions.length === 1
  })
}

export function approvalDecision(
  request: AgentRequest,
  option: NonNullable<AgentRequest['options']>[number],
): AgentRequestDecision | null {
  if (!eligibleApprovalOptions(request).some(candidate => candidate.id === option.id)) return null
  if (option.decision !== undefined) return option.decision
  if (option.kind === 'allow' && option.scope !== 'session' && option.scope !== 'project') {
    return { kind: 'approve', optionId: option.id }
  }
  if (option.kind === 'deny') return { kind: 'deny' }
  return null
}

export function questionDecision(
  request: AgentRequest,
  answers: Readonly<Record<string, string | ReadonlyArray<string>>>,
): AgentRequestDecision | null {
  if (request.kind !== 'question' || request.questions.length === 0) return null
  const result: Record<string, string | string[]> = {}
  for (const question of request.questions) {
    const answer = validatedQuestionAnswer(question, answers[question.id])
    if (answer === null) return null
    result[question.id] = answer
  }
  return { kind: 'answers', answers: result }
}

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
