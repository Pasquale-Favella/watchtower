import { CRON_FIELDS, type CronField, cronParts, cronProblem } from '@watchtower/shared/cron-expression'

interface TextRange {
  readonly start: number
  readonly end: number
}

const tokenRanges = (text: string): ReadonlyArray<TextRange> =>
  [...text.matchAll(/\S+/g)].map(match => ({ start: match.index, end: match.index + match[0].length }))

/** The field the caret is in, or the one it would start by typing there. */
export function fieldAt(text: string, caret: number): CronField | null {
  const tokens = tokenRanges(text)
  const inside = tokens.findIndex(token => caret >= token.start && caret <= token.end)
  const index = inside >= 0 ? inside : tokens.filter(token => token.end < caret).length
  return CRON_FIELDS[index] ?? null
}

/** Where to put the selection for a field. An absent field is written after the last one. */
export function fieldRange(text: string, field: CronField): TextRange {
  const end = { start: text.length, end: text.length }
  return tokenRanges(text)[CRON_FIELDS.indexOf(field)] ?? end
}

/** What people copy along with an expression: quotes, line breaks, and the command of a crontab line. */
export function pastedCron(pasted: string): string {
  const [line = ''] = pasted
    .split(/\r?\n/)
    .map(text => text.trim())
    .filter(text => text !== '' && !text.startsWith('#'))
  const parts = line
    .replace(/^[-\s]*(?:cron|schedule)\s*[:=]\s*/i, '')
    .replace(/^["'`]+/, '')
    .replace(/["'`]+(?:\s+#.*)?$/, '')
    .split(/\s+/)
  const [first = ''] = parts
  if (first.startsWith('@')) return first
  const looksLikeField = (part: string) => /^[\d*][\d*,/?LW#-]*$|^[a-z]{3}(?:[-,][a-z]{3})*$/i.test(part)
  const command = parts.findIndex((part, index) => index >= CRON_FIELDS.length && !looksLikeField(part))
  return (command < 0 ? parts : parts.slice(0, CRON_FIELDS.length)).join(' ')
}

/** Fields are still missing and those written so far are right, as while typing. */
export function isUnfinished(value: string): boolean {
  const written = cronParts(value).length
  if (written >= CRON_FIELDS.length) return false
  const field = cronProblem(value)?.field ?? null
  return written === 0 || field === CRON_FIELDS[written]
}
