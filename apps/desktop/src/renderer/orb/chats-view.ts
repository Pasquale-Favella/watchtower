import type { OrbAttention, OrbChat, OrbChats, OrbSummary } from '@watchtower/shared/schemas/orb-chats'

import type { MascotCharacter } from '@/renderer/components/mascot/mascot-character'
import type { MascotMood } from '@/renderer/components/mascot/WatchtowerMascot'

export type OrbTone = 'amber' | 'indigo' | 'red' | 'primary' | 'blue' | 'quiet'

export type OrbItem = OrbAttention | ({ readonly _tag: 'Failed' } & OrbChat)
export type OrbItemKind = 'approval' | 'question' | 'alert' | 'failed' | 'proposal'

export interface OrbLook {
  readonly tone: Exclude<OrbTone, 'blue' | 'quiet'>
  readonly mood: MascotMood
  readonly character: MascotCharacter
}

/** Most urgent first. */
const KINDS: ReadonlyArray<OrbItemKind> = ['approval', 'question', 'alert', 'failed', 'proposal']

export const ORB_LOOKS: Record<OrbItemKind, OrbLook> = {
  approval: { tone: 'amber', mood: 'approval', character: 'watchtower' },
  question: { tone: 'indigo', mood: 'question', character: 'watchtower' },
  alert: { tone: 'amber', mood: 'alert', character: 'watchtower' },
  failed: { tone: 'red', mood: 'alert', character: 'watchtower' },
  proposal: { tone: 'primary', mood: 'approval', character: 'director' },
}

export interface OrbSegment {
  readonly tone: OrbTone
  readonly chats: number
}

export interface OrbView {
  /** Null while nothing needs the user. */
  readonly look: OrbLook | null
  readonly waiting: number
  readonly segments: ReadonlyArray<OrbSegment>
  readonly status: string | null
}

/** What ended while the user was in the app window is no news. */
export const endedWhileAway = <T extends { readonly since: string }>(
  chats: ReadonlyArray<T>,
  awaySince: number | null,
): ReadonlyArray<T> => (awaySince === null ? [] : chats.filter(chat => Date.parse(chat.since) >= awaySince))

const chatCount = (count: number) => `${count} ${count === 1 ? 'chat' : 'chats'}`

export function orbView(summary: OrbSummary, awaySince: number | null): OrbView {
  const ended = endedWhileAway(summary.ended, awaySince)
  const failed = ended.filter(chat => chat.failed).length
  const counts: Record<OrbItemKind, number> = {
    approval: summary.approvals,
    question: summary.questions,
    alert: summary.alerts,
    failed,
    proposal: summary.proposals,
  }
  const first = KINDS.find(kind => counts[kind] > 0)
  const waiting = KINDS.reduce((total, kind) => total + counts[kind], 0)
  const segments: ReadonlyArray<OrbSegment> = [
    { tone: 'amber', chats: summary.approvals + summary.alerts },
    { tone: 'indigo', chats: summary.questions },
    { tone: 'red', chats: failed },
    { tone: 'primary', chats: summary.proposals },
    { tone: 'blue', chats: summary.working },
    { tone: 'quiet', chats: ended.length - failed },
  ]
  return {
    look: first ? ORB_LOOKS[first] : null,
    waiting,
    segments: segments.filter(segment => segment.chats > 0),
    status:
      waiting > 0
        ? `${chatCount(waiting)} ${waiting === 1 ? 'needs' : 'need'} you`
        : summary.working > 0
          ? `${chatCount(summary.working)} working`
          : null,
  }
}

export function itemKind(item: OrbItem): OrbItemKind {
  switch (item._tag) {
    case 'Request':
      return item.kind
    case 'Alert':
      return 'alert'
    case 'Failed':
      return 'failed'
    case 'Proposal':
      return 'proposal'
  }
}

export function itemLabel(item: OrbItem): string {
  switch (item._tag) {
    case 'Request':
      return item.kind === 'approval' ? 'Approval needed' : 'Answer needed'
    case 'Alert':
      return 'Check what it did'
    case 'Failed':
      return 'Last run failed'
    case 'Proposal':
      if (item.outcome === 'retry') return 'Director wants to try again'
      return item.message === null ? 'Director needs you' : 'Director has a reply'
  }
}

/** Another request of the same chat is another item, so an answer never lands on what replaced it. */
export function itemKey(item: OrbItem): string {
  switch (item._tag) {
    case 'Request':
      return `request:${item.taskId}:${item.request ? `${item.request.runId}:${item.request.requestId}` : item.since}`
    case 'Alert':
    case 'Failed':
      return `${item._tag}:${item.taskId}:${item.since}`
    case 'Proposal':
      return `proposal:${item.proposalId}`
  }
}

export function orbItems(chats: OrbChats, awaySince: number | null): ReadonlyArray<OrbItem> {
  const failed = endedWhileAway(chats.failed, awaySince).map((chat): OrbItem => ({ _tag: 'Failed', ...chat }))
  const urgent = chats.attention.filter(item => item._tag !== 'Proposal')
  const proposals = chats.attention.filter(item => item._tag === 'Proposal')
  return [...urgent, ...failed, ...proposals]
}

const ARCS_MAX = 8
const RADIUS = 25.6
const CIRCUMFERENCE = 2 * Math.PI * RADIUS
/** The badge covers the rest of the circle. */
const SPAN_WITH_BADGE = 285 / 360
const GAP = 5.6

export interface OrbArc {
  readonly tone: OrbTone
  readonly length: number
  readonly start: number
}
export const ORB_RING = { radius: RADIUS, circumference: CIRCUMFERENCE }

/** One arc for each chat, or one for each state when there are too many to tell apart. */
export function orbArcs(segments: ReadonlyArray<OrbSegment>, badge: boolean): ReadonlyArray<OrbArc> {
  const total = segments.reduce((sum, segment) => sum + segment.chats, 0)
  const parts =
    total <= ARCS_MAX
      ? segments.flatMap(({ tone, chats }) => Array.from({ length: chats }, () => ({ tone, chats: 1 })))
      : segments
  const span = CIRCUMFERENCE * (badge ? SPAN_WITH_BADGE : 1)
  const gap = parts.length > 1 || badge ? GAP : 0
  let before = 0
  return parts.map(({ tone, chats }) => {
    const start = (span * before) / total + gap / 2
    before += chats
    return { tone, start, length: Math.max((span * chats) / total - gap, 0.1) }
  })
}
