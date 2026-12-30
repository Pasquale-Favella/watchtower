import {
  CRON_FIELDS,
  CRON_LIMITS,
  CRON_SHORTCUTS,
  type CronField,
  cronParts,
  cronProblem,
} from '@watchtower/shared/cron-expression'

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

const isShortcut = (text: string) =>
  Object.hasOwn(CRON_SHORTCUTS, text.toLowerCase()) || text.toLowerCase() === '@reboot'

function expressionIn(text: string): string | null {
  const [first = ''] = cronParts(text)
  if (isShortcut(first)) return first
  const fields = leadingFields(text.replace(/[;,\s]+$/, ''))
  return fields.length >= CRON_FIELDS.length ? fields.join(' ') : null
}

const ZONE_BEFORE = /^(?:export\s+)?(?:CRON_)?TZ\s*[=:]\s*["']?([\w/+-]+)["']?[;,]?\s*/i
const ZONE_SETTING = /(?:^|[{,\s])["']?(?:time_?zone|tz)["']?\s*[:=]\s*["']?([\w/+-]+)/i

function zoneIn(lines: ReadonlyArray<string>): string | undefined {
  for (const line of lines) {
    // After an expression comes its command, whose own time zone does not change when it starts.
    if (expressionIn(line) !== null) continue
    const zone = (ZONE_BEFORE.exec(line) ?? ZONE_SETTING.exec(line))?.[1]
    if (zone) return zone
  }
  return undefined
}

/**
 * The expression in a crontab line, a YAML or JSON setting or plain text. One that is not valid is returned too, so the
 * error is about what was pasted. Null when the text is not an expression.
 */
export function pastedCron(pasted: string): string | null {
  const lines = pasted
    .split(/\r?\n/)
    .map(line => line.replace(/^\s*-\s+/, '').trim())
    .filter(line => line !== '' && !line.startsWith('#'))
  // A time zone beside the expression changes when it starts, so it stays for the error to explain.
  const zone = zoneIn(lines)
  const found = firstExpression(lines)
  if (found !== null) return zone ? `TZ=${zone} ${found}` : found
  const [only = ''] = lines
  const looksLikeCron = /^(?:[\d*?]|(?:CRON_)?TZ=)/.test(only) && cronParts(only).length >= CRON_FIELDS.length
  return lines.length === 1 && looksLikeCron ? cronParts(only).join(' ') : null
}

function firstExpression(lines: ReadonlyArray<string>): string | null {
  for (const line of lines) {
    // The start of the line comes first: a command after it can have numbers in quotes.
    const quoted = [...line.matchAll(/["'`“‘](.*?)["'`”’]/g)].map(match => match[1] ?? '')
    for (const text of [line, line.replace(ZONE_BEFORE, ''), line.replace(/^\w+\s*[:=]\s*/, ''), ...quoted]) {
      const expression = expressionIn(text)
      if (expression !== null) return expression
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

/** A range, list, step or name that is still being written, such as `9-1` on the way to `9-17`. */
function isPartial(field: CronField, token: string): boolean {
  if (/[-/,]$/.test(token) || /(?:^|[-,])[a-z]{1,2}$/i.test(token)) return true
  const range = /(?:^|,)(\d+)-(\d)$/.exec(token)
  if (!range) return false
  const [from, to] = [Number(range[1]), Number(range[2])]
  return from > to && to > 0 && to * 10 <= CRON_LIMITS[field].max && from <= to * 10 + 9
}

/** The field under the caret is wrong only because it is not complete. */
export function isMidField(value: string, active: CronField | null): boolean {
  const field = cronProblem(value)?.field ?? null
  return field !== null && field === active && isPartial(field, cronParts(value)[CRON_FIELDS.indexOf(field)] ?? '')
}

/** Nothing typed so far is wrong: fields are missing at the end, or the one under the caret is not complete. */
export function isUnfinished(value: string, active: CronField | null): boolean {
  const problem = cronProblem(value)
  if (problem === null) return false
  if (/^@[a-z]*$/i.test(value.trim()))
    return Object.keys(CRON_SHORTCUTS).some(name => name.startsWith(value.trim().toLowerCase()))
  const { length } = cronParts(value)
  return length === 0 || problem.field === CRON_FIELDS[length] || isMidField(value, active)
}

/** The text with `*` for the fields before `field` that are missing, ready to write that one. */
export function padTo(value: string, field: CronField): string {
  const parts = cronParts(value)
  const missing = CRON_FIELDS.indexOf(field) - parts.length
  return missing < 0 ? value : [...parts, ...Array.from({ length: missing }, () => '*'), ''].join(' ')
}
