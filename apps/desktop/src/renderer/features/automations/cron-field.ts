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

const FIRST_FIELDS = /^[\d*][\d*,/?-]*$/
const NAMED_FIELDS =
  /^(?:[\d*?][\d*,/?LW#-]*|(?:jan|feb|mar|apr|may|jun|jul|aug|sep|oct|nov|dec|sun|mon|tue|wed|thu|fri|sat)\b.*)$/i

/** The fields a text starts with, up to six so that one with seconds is explained instead of cut. */
function leadingFields(text: string): ReadonlyArray<string> {
  const parts = cronParts(text)
  const end = parts.findIndex((part, index) => !(index < 2 ? FIRST_FIELDS : NAMED_FIELDS).test(part))
  return (end < 0 ? parts : parts.slice(0, end)).slice(0, CRON_FIELDS.length + 1)
}

/** The expression in a crontab line, a YAML or JSON setting or plain text. Null when there is none. */
export function pastedCron(pasted: string): string | null {
  for (const line of pasted.split(/\r?\n/)) {
    if (/^\s*#/.test(line)) continue
    const quoted = [...line.matchAll(/(["'`])(.*?)\1/g)].map(match => match[2] ?? '')
    for (const text of [...quoted, line.replace(/^[-\s]*\w+\s*[:=]\s*/, ''), line]) {
      const [first = ''] = cronParts(text)
      if (/^@[a-z]+$/i.test(first)) return first
      const fields = leadingFields(text)
      if (fields.length >= CRON_FIELDS.length) return fields.join(' ')
    }
  }
  return null
}

/** Types like the user, so Undo brings back what was there. */
export function typeOver(input: HTMLInputElement | null, text: string): void {
  if (!input) return
  input.focus()
  input.select()
  document.execCommand('insertText', false, text)
}

/** A range, list, step or name that is still being written. */
const isPartial = (token: string) => /[-/,]$/.test(token) || /(?:^|[-,])[a-z]{1,2}$/i.test(token)

/** Nothing typed so far is wrong: fields are missing at the end, or the one under the caret is not complete. */
export function isUnfinished(value: string, active: CronField | null): boolean {
  const parts = cronParts(value)
  const field = cronProblem(value)?.field ?? null
  if (parts.length === 0 || field === CRON_FIELDS[parts.length]) return true
  return field !== null && field === active && isPartial(parts[CRON_FIELDS.indexOf(field)] ?? '')
}
