import type { MergeMethod } from '@/renderer/features/workspace/source-control-preferences.js'
import type { ForgeDiscovery } from '@/shared/rpc/source-control.js'
import type { ForgeDefinition } from '@/shared/schemas/forges.js'
import type { ForgeSettingsView } from '@/shared/schemas/source-control-settings.js'

export type SourceControlTone = 'available' | 'unavailable' | 'checking'

export function gitTone(git: { readonly available: boolean } | null): SourceControlTone {
  if (git === null) return 'checking'
  return git.available ? 'available' : 'unavailable'
}

export function gitSummary(git: { readonly available: boolean } | null): string {
  if (git === null) return 'Checking Git…'
  return git.available ? 'Available' : 'Not available: install Git and rescan.'
}

/** The account is shown only while the one the user asked to see is still the signed-in one; a different account re-hides. */
export function isAccountRevealed(revealedAccount: string | null, account: string | null): boolean {
  return account !== null && revealedAccount === account
}

/** A merge starts from the configured default; `chosen` is only a selection made inside the open dialog. */
export function effectiveMergeMethod(chosen: MergeMethod | null, configured: MergeMethod): MergeMethod {
  return chosen ?? configured
}

export interface ForgeStatus {
  readonly tone: SourceControlTone
  readonly summary: string
  /** A short badge for a state that needs attention; null when all is well. */
  readonly badge: string | null
}

/**
 * How a forge is reached right now: a saved token, the CLI login, or not at all. `discovery` and `settings` are null
 * while they load.
 */
export function forgeStatus(
  definition: ForgeDefinition,
  discovery: ForgeDiscovery | null,
  settings: ForgeSettingsView | null,
): ForgeStatus {
  if (discovery === null || settings === null)
    return { tone: 'checking', summary: `Checking ${definition.label}…`, badge: null }
  const enabled = settings.hosts.filter(host => host.enabled)
  if (enabled.length === 0) return { tone: 'unavailable', summary: 'Every host is turned off.', badge: 'Off' }
  const tokens = enabled.filter(host => host.hasToken).map(host => host.host)
  if (tokens.length > 0)
    return { tone: 'available', summary: `Using the token saved for ${tokens.join(', ')}.`, badge: null }
  const cli = definition.cli
  switch (discovery.cli) {
    case 'ready':
      return { tone: 'available', summary: `Signed in with ${cli?.label ?? 'its CLI'}.`, badge: null }
    case 'installed':
      return {
        tone: 'available',
        summary: `${cli?.label ?? 'Its CLI'} is installed; its sign-in is used. Run ${cli?.loginCommand ?? 'its login'} if requests fail.`,
        badge: null,
      }
    case 'unauthenticated':
      return {
        tone: 'unavailable',
        summary: `Sign in with ${cli?.loginCommand ?? 'its CLI'} on this computer, or save a token.`,
        badge: 'Not authenticated',
      }
    case 'unavailable':
      return {
        tone: 'unavailable',
        summary: `Install the ${cli?.label ?? 'CLI'} (${cli?.executable ?? ''}) or save a token.`,
        badge: 'Not configured',
      }
    case 'not-required':
      return {
        tone: 'unavailable',
        summary: 'Public repositories only. Save a token to reach private ones and to make changes.',
        badge: 'Needs a token',
      }
  }
}
