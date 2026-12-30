import {
  type DesignAuthor,
  type DesignScreen,
  designScreenChanged,
  type DesignScreenStatus,
  type DesignSummary,
} from '@watchtower/shared/schemas/design'

export type DesignStatus = DesignScreenStatus | 'changed'

export const STATUS_LABEL: Readonly<Record<DesignStatus, string>> = {
  draft: 'Draft',
  review: 'Ready for review',
  approved: 'Approved',
  implemented: 'Implemented',
  changed: 'Changed since approval',
}

/** The status colours mix in some of the text colour, because alone they are too light for small text on the light theme. */
export const WARNING_TEXT = 'text-[color-mix(in_oklab,var(--warning)_70%,var(--foreground))]'

export const screenStatus = (screen: DesignScreen): DesignStatus =>
  designScreenChanged(screen) ? 'changed' : screen.status

type Counts = Pick<DesignSummary, 'screenCount' | 'reviewCount' | 'changedCount' | 'approvedCount' | 'implementedCount'>

/** What most needs the user comes first; a settled status needs every screen. */
export function designStatus(counts: Counts): DesignStatus {
  if (counts.reviewCount > 0) return 'review'
  if (counts.changedCount > 0) return 'changed'
  if (counts.screenCount === 0) return 'draft'
  if (counts.implementedCount === counts.screenCount) return 'implemented'
  return counts.approvedCount + counts.implementedCount === counts.screenCount ? 'approved' : 'draft'
}

export const DESIGN_FILTERS = [
  { value: 'all', label: 'All' },
  { value: 'review', label: 'To review' },
  { value: 'approved', label: 'Approved' },
  { value: 'implemented', label: 'Implemented' },
] as const
export type DesignFilter = (typeof DESIGN_FILTERS)[number]['value']

export const isDesignFilter = (value: string): value is DesignFilter =>
  DESIGN_FILTERS.some(filter => filter.value === value)

export function matchesFilter(counts: Counts, filter: DesignFilter): boolean {
  const status = designStatus(counts)
  return filter === 'all' || status === filter || (filter === 'review' && status === 'changed')
}

export const screenCountLabel = (count: number): string => `${count} ${count === 1 ? 'screen' : 'screens'}`

export const authorLabel = (author: DesignAuthor): string => (author._tag === 'user' ? 'You' : author.name)

export function editedLabel(iso: string, nowMs: number): string {
  const minutes = Math.max(0, Math.floor((nowMs - Date.parse(iso)) / 60_000))
  if (minutes < 1) return 'just now'
  if (minutes < 60) return `${minutes}m ago`
  const hours = Math.floor(minutes / 60)
  if (hours < 24) return `${hours}h ago`
  const days = Math.floor(hours / 24)
  return days < 30 ? `${days}d ago` : new Date(iso).toLocaleDateString()
}
