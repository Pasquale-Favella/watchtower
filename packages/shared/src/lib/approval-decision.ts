import type { AgentRequest, AgentRequestDecision } from '../schemas/execution.js'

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
