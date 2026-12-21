import { stripVTControlCharacters } from 'node:util'

import { HARNESS_UPDATE_OUTPUT_LIMIT } from '@watchtower/shared/schemas/harness-maintenance'

const FAILURE_LINE_LIMIT = 200
const INPUT_LINE_LIMIT = 64 * 1024

const TOKEN_PATTERNS: readonly RegExp[] = [
  /\b(?:sk|pk|rk|xox[a-z])-+[A-Za-z0-9_-]+/gi,
  /\b(?:gh[pousr]|github_pat|npm|glpat|xox[a-z])_[A-Za-z0-9_-]+/gi,
  /\b(?:AKIA|ASIA)[A-Z0-9]{16}\b/g,
  /\bBearer\s+\S+/gi,
  /\b[\w.-]*(?:key|_?auth(?:Token)?|token|password|passwd|secret|credential)["']?\s*[=:]\s*(?:"[^"]*(?:"|$)|'[^']*(?:'|$)|[^\s,;]+)/gi,
  /\b(?=[A-Fa-f0-9]*\d)(?=[A-Fa-f0-9]*[A-Fa-f])[A-Fa-f0-9]{32,}\b/g,
  /\b(?=[A-Za-z0-9+]*\d)(?=[A-Za-z0-9+]*[A-Z])(?=[A-Za-z0-9+]*[a-z])[A-Za-z0-9+]{40,}={0,2}/g,
]

/** Only call with a complete line. An unquoted path can contain spaces, so redact through end of line. */
export function sanitizeOutput(line: string): string {
  let text = stripVTControlCharacters(line)
  // A remaining escape or format control might have split a token.
  // eslint-disable-next-line no-control-regex -- detect an unrecognized escape sequence
  if (/[\x1b\p{Cf}]/u.test(text)) return ''
  text = text
    .replaceAll('\t', ' ')
    .replace(/\p{Cc}/gu, '')
    .replace(/"(?:(?:[A-Z]:)?[/\\]|file:\/\/)[^"]*"|'(?:(?:[A-Z]:)?[/\\]|file:\/\/)[^']*'/gi, '[path]')
    .replace(/(?<![\w/\\])(?:[A-Z]:[/\\]|[/\\](?!\s)|file:\/\/).*$/i, '[path]')
  for (const pattern of TOKEN_PATTERNS) text = text.replace(pattern, '[redacted]')
  return text.trim()
}

/** Keep the newest UTF-8 bytes without splitting a code point. */
export function capTail(text: string, limit = HARNESS_UPDATE_OUTPUT_LIMIT): string {
  const bytes = Buffer.from(text)
  if (bytes.length <= limit) return text
  let start = bytes.length - limit
  while (((bytes[start] ?? 0) & 0xc0) === 0x80) start += 1
  return bytes.toString('utf8', start)
}

export function outputTail(stderr: string, stdout: string): string | null {
  return capTail([stderr, stdout].filter(Boolean).join('\n\n')) || null
}

export function makeOutputCollector() {
  const decoder = new TextDecoder()
  let partial: string | null = ''
  let tail = ''
  let failureLine: string | null = null
  return {
    push(chunk: Uint8Array): void {
      const parts = decoder.decode(chunk, { stream: true }).split('\n')
      const last = parts.pop() ?? ''
      for (const part of parts) {
        const line =
          partial !== null && partial.length + part.length <= INPUT_LINE_LIMIT ? sanitizeOutput(partial + part) : ''
        partial = ''
        failureLine = /error|fail/i.test(line) && Buffer.byteLength(line) <= FAILURE_LINE_LIMIT ? line : null
        if (line) tail = capTail(tail ? tail + '\n' + line : line)
      }
      partial = partial !== null && partial.length + last.length <= INPUT_LINE_LIMIT ? partial + last : null
    },
    tail: () => tail,
    failureLine: () => failureLine,
  }
}
