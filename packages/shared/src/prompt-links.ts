/** Holds read-only chat and pull request snapshots. */
export const PROMPT_REFERENCE_DIRECTORY = 'prompt-references'

export type PromptReferenceKind = 'conversation' | 'pullRequest'

const REFERENCE_FILE_PREFIX: Readonly<Record<PromptReferenceKind, string>> = {
  conversation: 'chat-',
  pullRequest: 'pull-request-',
}

function escapeLinkLabel(label: string): string {
  return label.replaceAll('\\', '\\\\').replaceAll('[', '\\[').replaceAll(']', '\\]')
}

function encodeLinkDestination(path: string): string {
  return encodeURI(path)
    .replaceAll('(', '%28')
    .replaceAll(')', '%29')
    .replaceAll('#', '%23')
    .replaceAll('?', '%3F')
    .replaceAll('\\', '%5C')
}

export function promptReferenceFileName(kind: PromptReferenceKind, name: string): string {
  const slug = name.replace(/[^\p{L}\p{N}._-]+/gu, '-').slice(0, 60) || 'context'
  return `${REFERENCE_FILE_PREFIX[kind]}${slug}.md`
}

/** The link points at a read-only snapshot the agent reads on demand. */
export function promptReferenceToken(label: string, path: string): string {
  return `[${escapeLinkLabel(label.slice(0, 256))}](${encodeLinkDestination(path)}) `
}

/** Also accepts the older `PR-<n>.md` names. */
export function promptReferenceKind(path: string): PromptReferenceKind | null {
  const match = new RegExp(
    `(?:^|/)${PROMPT_REFERENCE_DIRECTORY}/[a-f0-9]{64}/(chat-|pull-request-|PR-\\d+\\.md$)[^/]*$`,
  ).exec(path.replaceAll('\\', '/'))
  if (!match) return null
  return match[1] === 'chat-' ? 'conversation' : 'pullRequest'
}

/** Names a delegation target; it does not change the Conversation's model. */
export function modelPromptToken(connectionId: string, modelId: string): string {
  return `model:${connectionId}/${modelId} `
}

/** `model:<connectionId>/<modelId>`, at the start or after whitespace or opening punctuation. */
export const MODEL_MENTION_SOURCE = '(^|[\\s(\\["\'])model:([A-Za-z0-9][\\w.:-]*)/([^\\s"\'`]+)'

/** Sentence punctuation after a mention is not part of the model id. */
export function trimModelMentionId(modelId: string): string {
  let trimmed = modelId.replace(/[.,;:!?]+$/, '')
  while (/[)\]]$/.test(trimmed)) {
    const close = trimmed.at(-1) === ')' ? ')' : ']'
    const open = close === ')' ? '(' : '['
    if (trimmed.split(open).length >= trimmed.split(close).length) break
    trimmed = trimmed.slice(0, -1).replace(/[.,;:!?]+$/, '')
  }
  return trimmed
}

export function filePromptToken(path: string): string {
  const trimmed = path.replace(/[\\/]+$/, '')
  const parentStart = Math.max(trimmed.lastIndexOf('/'), trimmed.lastIndexOf('\\')) + 1
  const basename =
    path.endsWith('\\') || path.endsWith('/')
      ? `${trimmed.slice(parentStart)}${path.at(-1)}`
      : trimmed.slice(parentStart)
  return `[${escapeLinkLabel(basename)}](${encodeLinkDestination(path)}) `
}
