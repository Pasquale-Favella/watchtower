import type { DirectorMode, DirectorOverview } from '@watchtower/shared/schemas/director'

export type CheckTimes = Pick<DirectorOverview, 'nextCheckAt' | 'lastCheck'>

export const clockTime = (at: number): string =>
  new Date(at).toLocaleTimeString(undefined, { hour: '2-digit', minute: '2-digit' })

export const nextCheckText = (nextCheckAt: number): string => `Next check at ${clockTime(nextCheckAt)}`

function lastCheckResult({ status, reason }: NonNullable<CheckTimes['lastCheck']>): string {
  if (status === 'started') return 'read your stopped chats'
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

export function automaticChecksText(mode: DirectorMode, { nextCheckAt, lastCheck }: CheckTimes): string {
  if (mode === 'off') return 'Off: Director reads your chats only when you press Check now.'
  if (nextCheckAt === null) return 'Starts once you choose an agent and a project.'
  const next = `${nextCheckText(nextCheckAt)}.`
  return lastCheck ? `${next} The one at ${clockTime(lastCheck.dueAt)} ${lastCheckResult(lastCheck)}.` : next
}
