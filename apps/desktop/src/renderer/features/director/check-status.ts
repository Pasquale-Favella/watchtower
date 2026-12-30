import type { DirectorMode, DirectorOverview } from '@watchtower/shared/schemas/director'

export type CheckTimes = Pick<DirectorOverview, 'nextCheckAt' | 'lastCheck'>

export const clockTime = (at: number): string =>
  new Date(at).toLocaleTimeString(undefined, { hour: '2-digit', minute: '2-digit' })

/** Names the day too when it is not today. */
const checkTime = (at: number, now: number): string => {
  const date = new Date(at)
  return date.toDateString() === new Date(now).toDateString()
    ? clockTime(at)
    : `${clockTime(at)} on ${date.toLocaleDateString('en-US', { weekday: 'short', day: 'numeric', month: 'short' })}`
}

export const nextCheckText = (nextCheckAt: number, now: number): string =>
  nextCheckAt <= now ? 'Next check in a moment' : `Next check at ${checkTime(nextCheckAt, now)}`

function lastCheckResult({ status, reason, agentRunStatus }: NonNullable<CheckTimes['lastCheck']>): string {
  if (status === 'started') {
    switch (agentRunStatus) {
      case 'failed':
      case 'uncertain':
      case 'recoveryRequired':
        return "couldn't finish"
      case 'interrupted':
        return 'was stopped'
      case 'completed':
      case null:
      case undefined:
        return 'read your stopped chats'
      case 'queued':
      case 'starting':
      case 'running':
      case 'awaitingInput':
      case 'interruptRequested':
        return 'is still running'
    }
  }
  if (status === 'queued') return 'is starting'
  switch (reason) {
    case 'nothing-to-do':
      return 'found no stopped chat'
    case 'busy':
    case 'overlap':
      return 'was skipped because Director was still working'
    case 'not-set-up':
      return 'needs an agent and a project'
    case 'missed':
    case 'changed':
      return 'was skipped'
    case 'unavailable':
    case null:
      return "couldn't start"
  }
}

export function automaticChecksText(mode: DirectorMode, { nextCheckAt, lastCheck }: CheckTimes, now: number): string {
  if (mode === 'off') return 'Off: Director reads your chats only when you press Check now.'
  if (nextCheckAt === null) return 'Starts once you choose an agent and a project.'
  const next = `${nextCheckText(nextCheckAt, now)}.`
  return lastCheck
    ? `${next} The one at ${checkTime(Date.parse(lastCheck.createdAt), now)} ${lastCheckResult(lastCheck)}.`
    : next
}
