import type { UpdateStatus } from '@watchtower/shared/schemas/updates'

import { releasePageUrl, REPO_URL } from '@/renderer/features/updates/updates'

/** What the "What's new" popover and dialog show for the update the app has found (never raw HTML). */
export interface ReleaseNotesView {
  readonly title: string
  readonly version: string | null
  /** Display date such as "Nov 25, 2026"; null when the release has no usable date. */
  readonly dateLabel: string | null
  /** Sanitized plain text / markdown produced in main; rendered as markdown text, never as HTML. */
  readonly body: string
  readonly url: string
}

/** The update phases in which a release is known to be newer than the running app. */
const NOTES_PHASES: ReadonlySet<UpdateStatus['phase']> = new Set(['available', 'downloading', 'ready', 'installing'])

export function formatReleaseDate(iso: string | null, locale = 'en-US'): string | null {
  if (iso === null) return null
  const time = Date.parse(iso)
  if (Number.isNaN(time)) return null
  return new Intl.DateTimeFormat(locale, { year: 'numeric', month: 'short', day: 'numeric', timeZone: 'UTC' }).format(
    new Date(time),
  )
}

/** Null unless a newer release with notes exists, so callers can hide the "What's new" entry points. */
export function releaseNotesView(status: UpdateStatus | null): ReleaseNotesView | null {
  if (status === null || !status.updateAvailable || !NOTES_PHASES.has(status.phase)) return null
  const body = status.releaseNotes?.trim() ?? ''
  if (body.length === 0) return null
  const name = status.releaseName?.trim() ?? ''
  return {
    title: name.length > 0 ? name : status.latestVersion ? `Watchtower ${status.latestVersion}` : 'Watchtower update',
    version: status.latestVersion,
    dateLabel: formatReleaseDate(status.releaseDate),
    body,
    url: status.tag ? releasePageUrl(status.tag) : `${REPO_URL}/releases/latest`,
  }
}

/** "Last checked just now" style text for the About section; null when the app has not checked yet. */
export function formatAppLastChecked(checkedAt: string | null, now: number): string | null {
  if (checkedAt === null) return null
  const time = Date.parse(checkedAt)
  if (Number.isNaN(time)) return null
  const minutes = Math.floor(Math.max(0, now - time) / 60_000)
  if (minutes < 1) return 'Last checked just now'
  if (minutes < 60) return `Last checked ${minutes} ${minutes === 1 ? 'minute' : 'minutes'} ago`
  const hours = Math.floor(minutes / 60)
  if (hours < 24) return `Last checked ${hours} ${hours === 1 ? 'hour' : 'hours'} ago`
  const days = Math.floor(hours / 24)
  return `Last checked ${days} ${days === 1 ? 'day' : 'days'} ago`
}
