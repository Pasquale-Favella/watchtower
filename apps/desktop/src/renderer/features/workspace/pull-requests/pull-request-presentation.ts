import { pullRequestRpcMessages } from '@watchtower/shared/rpc/workspace-pull-requests'
import {
  type ForgeDefinition,
  forgeDefinition,
  type ForgeKind,
  parseForgePullRequestUrl,
} from '@watchtower/shared/schemas/forges'

/** Accepts `123`, `#123` or a URL of one on this repository. */
export function parsePullRequestNumber(
  value: string,
  repository?: { readonly kind: ForgeKind; readonly webUrl: string },
): number | null {
  const numeric = /^#?([1-9]\d*)$/.exec(value.trim())
  if (numeric) return Number.isSafeInteger(Number(numeric[1])) ? Number(numeric[1]) : null
  return repository ? parseForgePullRequestUrl(repository, value) : null
}

export function pullRequestReference(number: number, title: string, url: string, selection?: string): string {
  const reference = `Pull request #${number}: ${title}\n${url}`
  return selection?.trim() ? `${reference}\n\n${selection.trim().slice(0, 16_384)}` : reference
}

/** "merge request" on GitLab, "pull request" elsewhere. */
export function forgeWording(kind: ForgeKind | undefined): ForgeDefinition {
  return forgeDefinition(kind ?? 'github')
}

export const capitalize = (value: string) => value.charAt(0).toUpperCase() + value.slice(1)

export type PullRequestFailureCode = keyof typeof pullRequestRpcMessages

/** Null for a message that did not come from the main process. */
export function pullRequestFailureCode(message: string): PullRequestFailureCode | null {
  for (const [code, text] of Object.entries(pullRequestRpcMessages))
    if (text === message) return code as PullRequestFailureCode
  return null
}

export interface PullRequestFailurePresentation {
  readonly title: string
  readonly description: string
  /** Settings can fix it: sign-in, a host turned off, a self-hosted host to add. */
  readonly settings: boolean
  /** Trying again can succeed. */
  readonly retry: boolean
}

/** `subject` is the forge's wording. The main process's message already names the cause and the way out. */
export function pullRequestFailure(message: string, subject: string): PullRequestFailurePresentation {
  const code = pullRequestFailureCode(message)
  switch (code) {
    case 'unauthenticated':
      return { title: 'Not signed in', description: message, settings: true, retry: true }
    case 'unsupported':
      return {
        title: 'No supported forge',
        description: `${message} A self-hosted forge can be added in Source control settings.`,
        settings: true,
        retry: false,
      }
    case 'disabled':
      return { title: 'Forge host turned off', description: message, settings: true, retry: false }
    case 'unavailable':
      return { title: 'Forge unreachable', description: message, settings: true, retry: true }
    case 'not-found':
      return { title: `${capitalize(subject)} not found`, description: message, settings: false, retry: true }
    case 'timeout':
      return { title: 'No response', description: message, settings: false, retry: true }
    case 'conflict':
      return { title: `${capitalize(subject)} changed`, description: message, settings: false, retry: true }
    case 'output-limit':
      return { title: 'Too large to show', description: message, settings: false, retry: false }
    case 'invalid-request':
    case 'failed':
    case null:
      return { title: `Could not load ${subject}s`, description: message, settings: false, retry: true }
  }
}
