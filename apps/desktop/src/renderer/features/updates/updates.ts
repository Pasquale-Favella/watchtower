export type { UpdateStatus } from '@watchtower/shared/schemas/updates'

/** Must be https to pass openExternal's guard. */
export const REPO_URL = 'https://github.com/Pasquale-Favella/watchtower'

/** Must be https to pass openExternal's guard. */
export function releasePageUrl(tag: string): string {
  return `${REPO_URL}/releases/tag/${encodeURIComponent(tag)}`
}
