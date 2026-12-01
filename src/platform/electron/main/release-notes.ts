/**
 * Release metadata for the in-app updater (ADR 0048). electron-updater's GitHub provider returns the release
 * body as HTML (or, for other providers, markdown or an array of per-version notes). This module turns every
 * shape into capped plain text with light markdown, so the renderer can show it as text and never as HTML.
 *
 * What is kept: headings, lists, emphasis, inline and fenced code, and http(s)/mailto links. What is dropped:
 * every other tag with its attributes (including event handlers), script/style/embedded content, comments,
 * images (no remote fetches, ADR 0012), and links with any other scheme.
 */

export const MAX_RELEASE_NOTES_LENGTH = 20_000
export const MAX_RELEASE_NAME_LENGTH = 200
const MAX_NOTE_GROUPS = 10

export interface ReleaseInfo {
  readonly releaseName: string | null
  readonly releaseNotes: string | null
  readonly releaseDate: string | null
}

export const NO_RELEASE_INFO: ReleaseInfo = { releaseName: null, releaseNotes: null, releaseDate: null }

/** The subset of electron-updater's UpdateInfo this module reads; every field is untrusted. */
export interface RawReleaseInfo {
  readonly releaseName?: unknown
  readonly releaseNotes?: unknown
  readonly releaseDate?: unknown
}

const NAMED_ENTITIES: ReadonlyMap<string, string> = new Map([
  ['amp', '&'],
  ['apos', "'"],
  ['gt', '>'],
  ['lt', '<'],
  ['nbsp', ' '],
  ['quot', '"'],
])

function decodeEntities(input: string): string {
  return input.replace(/&([a-zA-Z]+|#\d+|#[xX][0-9a-fA-F]+);/g, (whole, entity: string) => {
    const named = NAMED_ENTITIES.get(entity)
    if (named !== undefined) return named
    const codePoint =
      entity.startsWith('#x') || entity.startsWith('#X')
        ? Number.parseInt(entity.slice(2), 16)
        : entity.startsWith('#')
          ? Number.parseInt(entity.slice(1), 10)
          : Number.NaN
    // NUL, surrogates and out-of-range values never decode to text.
    if (!Number.isInteger(codePoint) || codePoint <= 0 || codePoint > 0x10ffff) return whole
    if (codePoint >= 0xd800 && codePoint <= 0xdfff) return whole
    return String.fromCodePoint(codePoint)
  })
}

const SAFE_LINK = /^(?:https?:\/\/|mailto:)[^\s<>"]+$/i

/** Markdown link syntax needs balanced brackets and no parentheses in the destination. */
function markdownLink(text: string, href: string): string {
  const label = text.replace(/\s+/g, ' ').trim()
  const url = decodeEntities(href).trim()
  if (!SAFE_LINK.test(url)) return label
  if (label === '' || label === url) return url
  const destination = url.replace(/\(/g, '%28').replace(/\)/g, '%29')
  return '[' + label.replace(/[[\]]/g, '') + '](' + destination + ')'
}

const BLOCK_ELEMENTS = 'p|div|ul|ol|blockquote|table|tr|section|article|details|summary|hr'

/** Whole elements whose content is never prose. An unclosed one swallows the rest of the document. */
const DROPPED_ELEMENTS =
  /<(script|style|iframe|object|embed|template|noscript|svg|head|title)\b[^>]*>[\s\S]*?(?:<\/\1\s*>|$)/gi

function stripHtml(text: string): string {
  return text
    .replace(/<!--[\s\S]*?(?:-->|$)/g, '')
    .replace(/<![^>]*>|<\?[^>]*>/g, '')
    .replace(DROPPED_ELEMENTS, '')
    .replace(/<\/?[a-zA-Z][^>]*(?:>|$)/g, '')
}

function htmlToText(html: string): string {
  let text = html
    .replace(/<!--[\s\S]*?(?:-->|$)/g, '')
    .replace(/<![^>]*>|<\?[^>]*>/g, '')
    .replace(DROPPED_ELEMENTS, '')
  // Removing an element can join the halves of a split tag name, so sweep once more.
  text = text.replace(DROPPED_ELEMENTS, '')

  text = text.replace(/<pre\b[^>]*>([\s\S]*?)(?:<\/pre\s*>|$)/gi, (_whole, inner: string) => {
    const code = decodeEntities(inner.replace(/<[^>]*>/g, ''))
      .replace(/\r\n?/g, '\n')
      .replace(/^\n+|\n+$/g, '')
    // The fence must outlast any backtick run inside the code.
    const longest = Math.max(2, ...(code.match(/\x60+/g) ?? []).map(run => run.length))
    const fence = '\x60'.repeat(longest + 1)
    return '\n\n' + fence + '\n' + code + '\n' + fence + '\n\n'
  })

  text = text
    .replace(
      /<img\b[^>]*?\balt\s*=\s*(?:"([^"]*)"|'([^']*)')[^>]*>/gi,
      (_whole, a: string | undefined, b: string | undefined) => a ?? b ?? '',
    )
    .replace(/<img\b[^>]*>/gi, '')
    .replace(
      /<a\b[^>]*?\bhref\s*=\s*(?:"([^"]*)"|'([^']*)')[^>]*>([\s\S]*?)<\/a\s*>/gi,
      (_whole, a: string | undefined, b: string | undefined, label: string) =>
        markdownLink(label.replace(/<[^>]*>/g, ''), a ?? b ?? ''),
    )
    .replace(/<br\b[^>]*>/gi, '\n')
    .replace(/<li\b[^>]*>/gi, '\n- ')
    .replace(/<h([1-6])\b[^>]*>/gi, (_whole, level: string) => '\n\n' + '#'.repeat(Number(level)) + ' ')
    .replace(/<\/h[1-6]\s*>/gi, '\n\n')
    .replace(/<\/tr\s*>/gi, '\n')
    .replace(new RegExp('</?(?:' + BLOCK_ELEMENTS + ')\\b[^>]*>', 'gi'), '\n\n')
    .replace(/<\/?(?:strong|b)\b[^>]*>/gi, '**')
    .replace(/<\/?(?:em|i)\b[^>]*>/gi, '*')
    .replace(/<\/?code\b[^>]*>/gi, '\x60')
    // Every remaining tag goes with its attributes. An unterminated tag at the end is dropped as well.
    .replace(/<\/?[a-zA-Z][^>]*(?:>|$)/g, '')
  return stripHtml(decodeEntities(text))
}

// A destination may hold one level of balanced parentheses, so a hostile one cannot hide behind its own ")".
const MARKDOWN_IMAGE = /!\[((?:[^[\]\\\n]|\\[^\n]|\[[^[\]\n]*\])*)\](?:\((?:[^()\n]|\([^()\n]*\))*\)|\[[^\]\n]*\])?/g
const MARKDOWN_LINK = /\[([^\]\n]*)\]\(((?:[^()\n]|\([^()\n]*\))*)\)/g

/** Markdown the renderer might otherwise follow: remote images and links with a non-web scheme. */
function neutralizeMarkdown(text: string): string {
  return text
    .replace(MARKDOWN_IMAGE, '$1')
    .replace(/!\[/g, '[')
    .replace(MARKDOWN_LINK, (_whole, label: string, destination: string) => {
      const href = /^\s*<?([^\s>]*)/.exec(destination)?.[1] ?? ''
      return SAFE_LINK.test(href) ? '[' + label + '](' + href + ')' : label
    })
}

function tidy(text: string): string {
  return (
    text
      // eslint-disable-next-line no-control-regex -- stripping control characters from release-note markdown is the intent of this regex.
      .replace(/[\x00-\x08\x0b\x0c\x0e-\x1f\x7f]/g, '')
      .replace(/\r\n?/g, '\n')
      .replace(/\t/g, ' ')
      .split('\n')
      .map(line => line.replace(/\s+$/, ''))
      .join('\n')
      .replace(/\n{3,}/g, '\n\n')
      .trim()
  )
}

function cap(text: string, limit: number): string {
  if (text.length <= limit) return text
  let end = limit - 1
  // Do not cut a surrogate pair in half.
  const last = text.charCodeAt(end - 1)
  if (last >= 0xd800 && last <= 0xdbff) end -= 1
  return text.slice(0, end).trimEnd() + '…'
}

/** One note body (HTML or markdown) as markdown-ish text; empty input yields ''. */
export function sanitizeReleaseNote(note: unknown): string {
  if (typeof note !== 'string') return ''
  // Bound the work done on an enormous payload before parsing it.
  const bounded = note.length > MAX_RELEASE_NOTES_LENGTH * 4 ? note.slice(0, MAX_RELEASE_NOTES_LENGTH * 4) : note
  return tidy(neutralizeMarkdown(htmlToText(bounded)))
}

interface VersionedNote {
  readonly version: string
  readonly note: unknown
}

function isVersionedNote(value: unknown): value is VersionedNote {
  return typeof value === 'object' && value !== null && typeof (value as { version?: unknown }).version === 'string'
}

/** electron-updater yields a string (GitHub provider), an array of per-version notes, or nothing. */
export function sanitizeReleaseNotes(releaseNotes: unknown): string | null {
  if (typeof releaseNotes === 'string') return cap(sanitizeReleaseNote(releaseNotes), MAX_RELEASE_NOTES_LENGTH) || null
  if (!Array.isArray(releaseNotes)) return null
  const groups: string[] = []
  for (const entry of releaseNotes as readonly unknown[]) {
    if (!isVersionedNote(entry)) continue
    const body = sanitizeReleaseNote(entry.note)
    if (body === '') continue
    const version = tidy(neutralizeMarkdown(stripHtml(decodeEntities(entry.version)))).replace(/\s+/g, ' ')
    groups.push((version ? '## ' + cap(version, 80) + '\n\n' : '') + body)
    if (groups.length >= MAX_NOTE_GROUPS) break
  }
  return cap(groups.join('\n\n'), MAX_RELEASE_NOTES_LENGTH) || null
}

export function sanitizeReleaseName(releaseName: unknown): string | null {
  if (typeof releaseName !== 'string') return null
  const name = tidy(stripHtml(decodeEntities(releaseName))).replace(/\s+/g, ' ')
  return name === '' ? null : cap(name, MAX_RELEASE_NAME_LENGTH)
}

/** ISO form of a feed date, or null when it is missing or not a date. */
export function normalizeReleaseDate(releaseDate: unknown): string | null {
  if (typeof releaseDate !== 'string' && !(releaseDate instanceof Date)) return null
  const time = new Date(releaseDate).getTime()
  return Number.isFinite(time) ? new Date(time).toISOString() : null
}

export function extractReleaseInfo(info: RawReleaseInfo): ReleaseInfo {
  return {
    releaseName: sanitizeReleaseName(info.releaseName),
    releaseNotes: sanitizeReleaseNotes(info.releaseNotes),
    releaseDate: normalizeReleaseDate(info.releaseDate),
  }
}
