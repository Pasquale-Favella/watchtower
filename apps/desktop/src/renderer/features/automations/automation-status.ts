import type { AutomationView } from '@watchtower/shared/schemas/automation'
import type { ScheduleRun } from '@watchtower/shared/schemas/schedule'
import { differenceInCalendarDays } from 'date-fns'

import { compactElapsedTime } from '@/renderer/features/workspace/public.js'

const two = (value: number) => String(value).padStart(2, '0')

function clockTime(at: number): string {
  const date = new Date(at)
  return `${two(date.getHours())}:${two(date.getMinutes())}`
}

function nearDay(at: number, now: number): string {
  const date = new Date(at)
  const days = differenceInCalendarDays(date, now)
  if (days === 0) return 'today'
  if (days === 1) return 'tomorrow'
  if (days === -1) return 'yesterday'
  if (days > 1 && days < 7) return date.toLocaleDateString('en-US', { weekday: 'short' })
  const year = date.getFullYear() === new Date(now).getFullYear() ? {} : { year: 'numeric' as const }
  return date.toLocaleDateString('en-US', { month: 'short', day: 'numeric', ...year })
}

/** `today 15:00`, `tomorrow 09:00`, `Fri 09:00`, `Jan 5 09:00`. */
export const nearTime = (at: number, now: number): string => `${nearDay(at, now)} ${clockTime(at)}`

/** Names each day once: `today 09:00, 11:00, tomorrow 09:00`. */
export const nearTimes = (times: ReadonlyArray<number>, now: number): string =>
  times
    .map((at, index) => {
      const before = times[index - 1]
      return before !== undefined && nearDay(before, now) === nearDay(at, now) ? clockTime(at) : nearTime(at, now)
    })
    .join(', ')

export type RunTone = 'success' | 'warning' | 'destructive' | 'running' | 'muted'
export interface RunResult {
  readonly text: string
  readonly tone: RunTone
}

function skippedResult(reason: ScheduleRun['reason']): RunResult {
  switch (reason) {
    case 'busy':
    case 'overlap':
      return { text: 'Skipped: previous run still open', tone: 'warning' }
    case 'missed':
      return { text: 'Missed: Watchtower was closed or asleep', tone: 'warning' }
    case 'not-set-up':
      return { text: 'Skipped: its project is not available', tone: 'destructive' }
    case 'changed':
      return { text: 'Skipped: it was edited', tone: 'muted' }
    case 'nothing-to-do':
    case 'unavailable':
    case null:
      return { text: 'Skipped', tone: 'muted' }
  }
}

/** Without the time, which the list and the history show in their own way. */
export function runResult({ status, reason, agentRunStatus }: ScheduleRun): RunResult {
  switch (status) {
    case 'queued':
      return { text: 'Starting', tone: 'running' }
    case 'failed':
      return { text: "Failed: the agent couldn't start", tone: 'destructive' }
    case 'skipped':
      return skippedResult(reason)
    case 'started':
      switch (agentRunStatus) {
        case 'completed':
          return { text: 'Finished', tone: 'success' }
        case 'failed':
        case 'uncertain':
        case 'recoveryRequired':
          return { text: "Failed: the agent didn't finish", tone: 'destructive' }
        case 'interrupted':
          return { text: 'Stopped', tone: 'muted' }
        case 'awaitingInput':
          return { text: 'Waiting for you', tone: 'warning' }
        case 'queued':
        case 'starting':
        case 'running':
        case 'interruptRequested':
          return { text: 'Running', tone: 'running' }
        case undefined:
          return { text: 'Started', tone: 'muted' }
      }
  }
}

export function lastRunText({ lastRun }: Pick<AutomationView, 'lastRun'>, now: number): RunResult {
  if (!lastRun) return { text: 'Not run yet', tone: 'muted' }
  const result = runResult(lastRun)
  if (result.tone === 'running') return { ...result, text: `${result.text}…` }
  const age = compactElapsedTime(lastRun.createdAt, now)
  return { ...result, text: `${result.text}, ${age === 'now' ? 'just now' : `${age} ago`}` }
}

export function nextRunText({ enabled, nextDueAt, timing, lastRun }: AutomationView, now: number): string {
  if (nextDueAt !== null) return nextDueAt <= now ? 'Next: in a moment' : `Next: ${nearTime(nextDueAt, now)}`
  return !enabled && timing._tag === 'once' && lastRun && timing.at <= now ? 'Done' : 'Paused'
}

/** For the sidebar, where only the nearest start fits. */
export function soonestStart(automations: ReadonlyArray<AutomationView>, now: number): string | null {
  const starts = automations.flatMap(({ nextDueAt }) => (nextDueAt === null ? [] : [nextDueAt]))
  if (starts.length === 0) return null
  const minutes = Math.max(0, Math.ceil((Math.min(...starts) - now) / 60_000))
  if (minutes === 0) return 'now'
  if (minutes < 60) return `next ${minutes}m`
  return minutes < 24 * 60 ? `next ${Math.round(minutes / 60)}h` : `next ${Math.round(minutes / (24 * 60))}d`
}
