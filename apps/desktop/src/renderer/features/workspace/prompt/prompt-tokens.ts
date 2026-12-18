/**
 * File references, attachment chips, and currency-prefixed skill tokens in prompt text.
 * Raw text needs a trailing delimiter; an
 * already confirmed editor token can be preserved when that delimiter is removed.
 */

import { parseChatLinkHref } from '@watchtower/shared/chat-links'
import { promptAnnotationLabel } from '@watchtower/shared/prompt-annotations'
import {
  MODEL_MENTION_SOURCE,
  type PromptReferenceKind,
  promptReferenceKind,
  trimModelMentionId,
} from '@watchtower/shared/prompt-links'
import { parseReplyLinkHref } from '@watchtower/shared/reply-links'
import type { PromptAttachment } from '@watchtower/shared/schemas/prompt-context'

/** What a reference chip points at: a chat, a pull request, or the response a message replies to. */
export type PromptTokenReferenceKind = PromptReferenceKind | 'reply'

/** The reference kind an editor node stored; an unknown value reads as a chat reference, as it always has. */
export function tokenReferenceKind(value: unknown): PromptTokenReferenceKind {
  return value === 'pullRequest' || value === 'reply' ? value : 'conversation'
}

/** How a reference chip is announced: "Chat reference …", "Pull request reference …", "Reply to …". */
export function referenceAccessibleName(kind: PromptTokenReferenceKind, label: string): string {
  if (kind === 'reply') return `Reply to ${label}`
  return `${kind === 'pullRequest' ? 'Pull request' : 'Chat'} reference ${label}`
}

export type PromptInlineToken =
  | {
      readonly type: 'mention'
      readonly value: string
      readonly source: string
      readonly start: number
      readonly end: number
    }
  | {
      readonly type: 'skill'
      readonly value: string
      readonly source: string
      readonly start: number
      readonly end: number
    }
  | {
      readonly type: 'command'
      readonly value: string
      readonly source: string
      readonly start: number
      readonly end: number
    }
  | {
      readonly type: 'attachment'
      readonly value: string
      readonly source: string
      readonly start: number
      readonly end: number
    }
  | {
      /** A chat or reply link, or a chat or pull request snapshot; `value` is the link destination or snapshot path. */
      readonly type: 'reference'
      readonly value: string
      readonly kind: PromptTokenReferenceKind
      readonly label: string
      readonly source: string
      readonly start: number
      readonly end: number
    }
  | {
      /** A model mention; `value` is `<connectionId>/<modelId>`. */
      readonly type: 'model'
      readonly value: string
      readonly source: string
      readonly start: number
      readonly end: number
    }

export interface PromptInlineTokensOptions {
  readonly preserveTrailingFrom?: readonly PromptInlineToken[]
  readonly resolveCommand?: (name: string) => { readonly label: string } | null
  readonly allowTrailingEnd?: boolean
  readonly resolveAttachment?: (id: string) => PromptAttachment | null
  readonly resolveReference?: (path: string) => PromptAttachment | null
  /** Whether a model mention names a known connection; unknown mentions stay plain text. */
  readonly resolveModel?: (connectionId: string, modelId: string) => boolean
}

export type PromptSegment =
  | { readonly type: 'text'; readonly text: string }
  | {
      readonly type: 'mention'
      readonly path: string
      readonly source: string
      readonly label: string
      readonly attachment?: PromptAttachment
    }
  | { readonly type: 'skill'; readonly name: string; readonly source: string; readonly label: string }
  | { readonly type: 'command'; readonly name: string; readonly source: string; readonly label: string }
  | {
      readonly type: 'attachment'
      readonly id: string
      readonly source: string
      readonly label: string
      readonly mediaType: string
      readonly attachment: PromptAttachment
    }
  | {
      readonly type: 'reference'
      readonly path: string
      readonly kind: PromptTokenReferenceKind
      readonly source: string
      readonly label: string
    }
  | { readonly type: 'model'; readonly connectionId: string; readonly modelId: string; readonly source: string }

const SKILL_MENTION_SOURCE =
  /(^|\s)\p{Sc}(?![0-9][0-9_]*(?:[kKmMbBtT]|[eE][0-9]+)?(?:\s|$))(?=[a-zA-Z0-9:_-]*[a-zA-Z])([a-zA-Z0-9][a-zA-Z0-9:_-]*)/u
    .source
export const SKILL_MENTION_PATTERN = new RegExp(`${SKILL_MENTION_SOURCE}(?=\\s|$)`, 'gu')
// Bound unmatched-bracket rescans to avoid quadratic work; only basenames survive.
const MAX_FILE_LINK_LABEL_LENGTH = 512
const URI_SCHEME_REGEX = /^[A-Za-z][A-Za-z0-9+.-]*:/
const WINDOWS_DRIVE_PATH_REGEX = /^[A-Za-z]:[\\/]/
const SCOPED_PACKAGE_REFERENCE_REGEX = /^[a-z0-9][a-z0-9._-]*\/[a-z0-9][a-z0-9_-]*(?:\/[^\s@"]+)*$/
const DECORATOR_CALL_REFERENCE_REGEX = /^[\p{ID_Start}_$][\p{ID_Continue}.$‌‍]*\(/u

export function basenameOfPath(path: string): string {
  const trimmed = path.replace(/[\\/]+$/, '')
  const separatorIndex = Math.max(trimmed.lastIndexOf('/'), trimmed.lastIndexOf('\\'))
  const basename = separatorIndex >= 0 ? trimmed.slice(separatorIndex + 1) : trimmed
  if (!basename) return path
  if (path.endsWith('\\')) return `${basename}\\`
  if (path.endsWith('/')) return `${basename}/`
  return basename
}

/** The chip label of a snapshot reference. Links written before typed labels carried the snapshot file name. */
export function referenceLabel(kind: PromptReferenceKind, label: string, path: string): string {
  const basename = basenameOfPath(path)
  if (label !== basename) return label
  const name = basename.replace(/\.md$/i, '')
  if (kind === 'pullRequest') return `#${/(\d+)$/.exec(name)?.[1] ?? name}`
  return name.replace(/^chat-/, '').replaceAll('-', ' ') || label
}

/** Splits a model mention value into its connection and model ids at the first slash. */
export function modelMentionParts(value: string): { readonly connectionId: string; readonly modelId: string } {
  const slash = value.indexOf('/')
  return { connectionId: value.slice(0, slash), modelId: value.slice(slash + 1) }
}

function collectModelTokens(text: string, options: PromptInlineTokensOptions): PromptInlineToken[] {
  const matches: PromptInlineToken[] = []
  if (!options.resolveModel) return matches
  for (const match of text.matchAll(new RegExp(MODEL_MENTION_SOURCE, 'gu'))) {
    const prefix = match[1] ?? ''
    const connectionId = match[2] ?? ''
    const modelId = trimModelMentionId(match[3] ?? '')
    const rawEnd = (match.index ?? 0) + match[0].length
    const after = text[rawEnd]
    // Editor text needs a delimiter after the token, as every other chip does; a sent message may end with it.
    if (after === undefined ? !options.allowTrailingEnd : !/\s/.test(after)) continue
    if (!modelId || !options.resolveModel(connectionId, modelId)) continue
    const start = (match.index ?? 0) + prefix.length
    const end = start + 'model:'.length + connectionId.length + 1 + modelId.length
    matches.push({ type: 'model', value: `${connectionId}/${modelId}`, source: text.slice(start, end), start, end })
  }
  return matches
}

function collectMentionTokens(text: string, allowTrailingEnd: boolean): PromptInlineToken[] {
  const matches: PromptInlineToken[] = []
  const delimiter = allowTrailingEnd ? '(?=\\s|$)' : '(?=\\s)'
  const fileLinkTokenRegex = new RegExp(
    `(^|\\s)\\[((?:\\\\.|[^\\]\\\\]){0,${MAX_FILE_LINK_LABEL_LENGTH}})\\]\\(([^)\\s]+)\\)${delimiter}`,
    'g',
  )
  const mentionTokenRegex = new RegExp(`(^|\\s)@(?:"((?:\\\\.|[^"\\\\])*)"|([^\\s@"]+))${delimiter}`, 'g')

  for (const match of text.matchAll(fileLinkTokenRegex)) {
    const fullMatch = match[0]
    const prefix = match[1] ?? ''
    const label = (match[2] ?? '').replaceAll(/\\(.)/g, '$1')
    const encodedPath = match[3] ?? ''
    const attachmentId = /^attachment:([a-f0-9]{64})$/.exec(encodedPath)?.[1]
    if (attachmentId) {
      if (!label) continue
      const start = (match.index ?? 0) + prefix.length
      const end = start + fullMatch.length - prefix.length
      matches.push({ type: 'attachment', value: attachmentId, source: text.slice(start, end), start, end })
      continue
    }
    const linkKind = !label
      ? null
      : parseChatLinkHref(encodedPath)
        ? 'conversation'
        : parseReplyLinkHref(encodedPath)
          ? 'reply'
          : null
    if (linkKind) {
      const start = (match.index ?? 0) + prefix.length
      const end = start + fullMatch.length - prefix.length
      matches.push({
        type: 'reference',
        value: encodedPath,
        kind: linkKind,
        label,
        source: text.slice(start, end),
        start,
        end,
      })
      continue
    }
    let path = encodedPath
    try {
      path = decodeURIComponent(encodedPath)
    } catch {
      /* Keep the raw destination when it is not valid percent encoding. */
    }
    const hasExternalScheme = URI_SCHEME_REGEX.test(path) && !WINDOWS_DRIVE_PATH_REGEX.test(path)
    if (!path || hasExternalScheme) continue
    const kind = promptReferenceKind(path)
    if (!kind && label !== basenameOfPath(path)) continue
    const start = (match.index ?? 0) + prefix.length
    const end = start + fullMatch.length - prefix.length
    const source = text.slice(start, end)
    if (kind)
      matches.push({
        type: 'reference',
        value: path,
        kind,
        label: referenceLabel(kind, label, path),
        source,
        start,
        end,
      })
    else matches.push({ type: 'mention', value: path, source, start, end })
  }

  for (const match of text.matchAll(mentionTokenRegex)) {
    const fullMatch = match[0]
    const prefix = match[1] ?? ''
    const quotedPath = match[2]
    const path = quotedPath !== undefined ? quotedPath.replaceAll(/\\(.)/g, '$1') : (match[3] ?? '')
    if (
      !path ||
      (quotedPath === undefined &&
        (SCOPED_PACKAGE_REFERENCE_REGEX.test(path) || DECORATOR_CALL_REFERENCE_REGEX.test(path)))
    )
      continue
    const start = (match.index ?? 0) + prefix.length
    const end = start + fullMatch.length - prefix.length
    matches.push({ type: 'mention', value: path, source: text.slice(start, end), start, end })
  }

  return matches
}

/** Every inline reference and `$skill` token in the text, ordered by position. */
export function collectPromptInlineTokens(
  text: string,
  options: PromptInlineTokensOptions = {},
): readonly PromptInlineToken[] {
  const matches = [
    ...collectMentionTokens(text, options.allowTrailingEnd ?? false),
    ...collectModelTokens(text, options),
  ]
  const skillTokenRegex = new RegExp(`${SKILL_MENTION_SOURCE}(?=${options.allowTrailingEnd ? '\\s|$' : '\\s'})`, 'gu')

  for (const match of text.matchAll(skillTokenRegex)) {
    const fullMatch = match[0]
    const prefix = match[1] ?? ''
    const value = match[2] ?? ''
    if (!value) continue
    const start = (match.index ?? 0) + prefix.length
    const end = start + fullMatch.length - prefix.length
    matches.push({ type: 'skill', value, source: text.slice(start, end), start, end })
  }

  const commandDelimiter = options.allowTrailingEnd ? '(?=\\s|$)' : '(?=\\s)'
  const commandTokenRegex = new RegExp(
    `(^|\\s)\\/([a-zA-Z0-9][a-zA-Z0-9:_-]*(?:\\/[a-zA-Z0-9][a-zA-Z0-9:_-]*)*)${commandDelimiter}`,
    'g',
  )
  for (const match of text.matchAll(commandTokenRegex)) {
    const prefix = match[1] ?? ''
    const value = match[2] ?? ''
    if (!value || !options.resolveCommand?.(value)) continue
    const start = (match.index ?? 0) + prefix.length
    const end = start + match[0].length - prefix.length
    matches.push({ type: 'command', value, source: text.slice(start, end), start, end })
  }

  for (const token of options.preserveTrailingFrom ?? []) {
    if (
      token.end === text.length &&
      text.slice(token.start, token.end) === token.source &&
      !matches.some(match => match.type === token.type && match.start === token.start && match.end === token.end)
    ) {
      matches.push(token)
    }
  }

  return matches.sort((left, right) => left.start - right.start)
}

/** Splits prompt text into flat text runs and token segments; token sources are exactly `text.slice(start, end)`. */
export function splitPromptTokens(
  text: string,
  resolveSkill: (name: string) => { readonly label: string } | null = () => null,
  options: PromptInlineTokensOptions = {},
): readonly PromptSegment[] {
  const segments: PromptSegment[] = []
  if (!text) return segments

  function pushText(value: string): void {
    if (!value) return
    const previous = segments.at(-1)
    if (previous?.type === 'text') {
      segments[segments.length - 1] = { type: 'text', text: previous.text + value }
    } else {
      segments.push({ type: 'text', text: value })
    }
  }

  let cursor = 0
  for (const match of collectPromptInlineTokens(text, options)) {
    if (match.start < cursor) continue
    if (match.start > cursor) pushText(text.slice(cursor, match.start))
    cursor = match.end
    if (match.type === 'attachment') {
      const attachment = options.resolveAttachment?.(match.value)
      if (!attachment) {
        pushText(match.source)
        continue
      }
      segments.push({
        type: 'attachment',
        id: match.value,
        source: match.source,
        label: attachment.annotation ? promptAnnotationLabel(attachment.annotation) : attachment.name,
        mediaType: attachment.mediaType,
        attachment,
      })
      continue
    }
    if (match.type === 'reference') {
      segments.push({
        type: 'reference',
        path: match.value,
        kind: match.kind,
        source: match.source,
        label: match.label,
      })
      continue
    }
    if (match.type === 'model') {
      segments.push({ type: 'model', ...modelMentionParts(match.value), source: match.source })
      continue
    }
    if (match.type === 'mention') {
      const attachment = options.resolveReference?.(match.value) ?? undefined
      segments.push({
        type: 'mention',
        path: match.value,
        source: match.source,
        label: basenameOfPath(match.value),
        ...(attachment ? { attachment } : {}),
      })
      continue
    }
    const skill = resolveSkill(match.value)
    if (match.type === 'command') {
      const command = options.resolveCommand?.(match.value)
      if (!command) {
        pushText(match.source)
        continue
      }
      segments.push({ type: 'command', name: match.value, source: match.source, label: command.label })
      continue
    }
    if (!skill) {
      pushText(match.source)
      continue
    }
    segments.push({ type: 'skill', name: match.value, source: match.source, label: skill.label })
  }

  if (cursor < text.length) pushText(text.slice(cursor))
  return segments
}

/** `Aria references` may cross token boundaries; whitespace beside a token starts a new word. */
export function selectionTouchesMentionBoundary(prompt: string, start: number, end: number): boolean {
  if (!prompt || start >= end) return false
  return collectPromptInlineTokens(prompt).some(token => {
    const beforeMentionIndex = token.start - 1
    const afterMentionIndex = token.end
    if (
      beforeMentionIndex >= 0 &&
      /\s/.test(prompt[beforeMentionIndex] ?? '') &&
      start <= beforeMentionIndex &&
      beforeMentionIndex < end
    )
      return true
    return /\s/.test(prompt[afterMentionIndex] ?? '') && start <= afterMentionIndex && afterMentionIndex < end
  })
}
