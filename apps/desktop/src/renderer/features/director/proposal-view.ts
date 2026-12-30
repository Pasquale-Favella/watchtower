import { type DirectorProposalView, isDirectorCheckRun } from '@watchtower/shared/schemas/director'
import type { ProjectId } from '@watchtower/shared/schemas/workspace'

export interface ProjectCount {
  readonly projectId: ProjectId
  readonly count: number
}

/**
 * The projects of `proposals`, the most recent first, with how many are in `shown`. `chosen` stays in the list when
 * its last proposal leaves, so the filter never changes by itself.
 */
export function projectCounts(
  proposals: ReadonlyArray<DirectorProposalView>,
  shown: ReadonlyArray<DirectorProposalView>,
  chosen: ProjectId | null,
): ReadonlyArray<ProjectCount> {
  const projects = new Set(proposals.map(proposal => proposal.projectId))
  if (chosen !== null) projects.add(chosen)
  return [...projects].map(projectId => ({
    projectId,
    count: shown.filter(proposal => proposal.projectId === projectId).length,
  }))
}

export const inProject = (proposals: ReadonlyArray<DirectorProposalView>, projectId: ProjectId | null) =>
  projectId === null ? proposals : proposals.filter(proposal => proposal.projectId === projectId)

export type ActivityFilter = 'all' | 'sent' | 'waiting' | 'closed'
export type ProposalTone = 'sent' | 'waiting' | 'finished' | 'quiet'

export interface ProposalLabel {
  readonly text: string
  readonly tone: ProposalTone
}

export function proposalLabel(proposal: DirectorProposalView): ProposalLabel {
  const { status, outcome, message, sentMessage, approvedBy } = proposal
  switch (status) {
    case 'sent':
      if (sentMessage === null) return { text: 'Retried', tone: 'sent' }
      if (approvedBy === 'director') return { text: 'Sent', tone: 'sent' }
      if (message === null) return { text: 'Answered', tone: 'sent' }
      return { text: sentMessage === message ? 'Approved' : 'Corrected', tone: 'sent' }
    case 'waiting':
      return { text: outcome === 'needsUser' ? 'Needs you' : 'Waiting for you', tone: 'waiting' }
    case 'dismissed':
      return { text: 'Skipped by you', tone: 'quiet' }
    case 'expired':
      return { text: 'Moved on', tone: 'quiet' }
    case 'noted':
      return outcome === 'finished' ? { text: 'Finished', tone: 'finished' } : { text: 'Nothing to do', tone: 'quiet' }
  }
}

/** The text that left, or the draft. A turn started again sent no text, whatever the draft was. */
export const shownMessage = ({ status, message, sentMessage }: DirectorProposalView): string | null =>
  status === 'sent' ? sentMessage : message

export function matchesFilter({ status }: DirectorProposalView, filter: ActivityFilter): boolean {
  switch (filter) {
    case 'all':
      return true
    case 'sent':
    case 'waiting':
      return status === filter
    case 'closed':
      return status !== 'sent' && status !== 'waiting'
  }
}

/** What the chat did with the message. */
export function resultText({ status, queued, result, settledAt }: DirectorProposalView): string | null {
  if (status !== 'sent') return null
  if (queued) return 'The message waits in the chat'
  if (!result) return 'The message left the queue without starting a turn'
  switch (result.status) {
    case 'completed':
      return `The chat finished ${after(settledAt, result.finishedAt)}`
    case 'failed':
      return `The turn failed ${after(settledAt, result.finishedAt)}`
    case 'interrupted':
      return 'The turn was stopped'
    case 'awaitingInput':
      return 'The chat asks you something'
    case 'uncertain':
    case 'recoveryRequired':
      return 'The turn needs your attention'
    case 'queued':
    case 'starting':
    case 'running':
    case 'interruptRequested':
      return 'The chat is working on it'
  }
}

function after(from: string | null, to: string | null): string {
  if (!from || !to) return ''
  const minutes = Math.round((Date.parse(to) - Date.parse(from)) / 60_000)
  if (minutes < 1) return 'in less than a minute'
  return minutes < 60 ? `${minutes}m later` : `${Math.round(minutes / 60)}h later`
}

export interface ActivityDay {
  readonly label: string
  readonly items: ReadonlyArray<DirectorProposalView>
}

const dayKey = (at: number) => new Date(at).toDateString()

/** Keeps the order of `proposals`, newest first. */
export function activityDays(proposals: ReadonlyArray<DirectorProposalView>, now: number): ReadonlyArray<ActivityDay> {
  const yesterday = new Date(now)
  yesterday.setDate(yesterday.getDate() - 1)
  const days = new Map<string, Array<DirectorProposalView>>()
  for (const proposal of proposals) {
    const key = dayKey(Date.parse(proposal.createdAt))
    const items = days.get(key)
    if (items) items.push(proposal)
    else days.set(key, [proposal])
  }
  return [...days].map(([key, items]) => ({
    label:
      key === dayKey(now)
        ? 'Today'
        : key === yesterday.toDateString()
          ? 'Yesterday'
          : new Date(key).toLocaleDateString('en-US', { weekday: 'long', month: 'long', day: 'numeric' }),
    items,
  }))
}

const ANSWERS_SHOWN = 20
const ANSWERS_NEEDED = 5

/** Helps the user judge whether Director is ready to answer alone. Null until there are enough answers. */
export function approvalRecord(proposals: ReadonlyArray<DirectorProposalView>): string | null {
  const answers = proposals
    .filter(
      ({ status, approvedBy, outcome, directorRunId }) =>
        // Orders given in the chat, and questions only the user can answer, say nothing about its drafts.
        directorRunId !== undefined &&
        isDirectorCheckRun(directorRunId) &&
        (outcome === 'message' || outcome === 'retry') &&
        (status === 'dismissed' || (status === 'sent' && approvedBy === 'user')),
    )
    .slice(0, ANSWERS_SHOWN)
  if (answers.length < ANSWERS_NEEDED) return null
  const unchanged = answers.filter(({ status, message, sentMessage }) => status === 'sent' && sentMessage === message)
  return `You approved ${unchanged.length} of the last ${answers.length} replies unchanged.`
}
