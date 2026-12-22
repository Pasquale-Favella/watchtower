import type {
  HarnessAuthInteraction,
  HarnessAuthMethod,
  HarnessAuthState,
} from '@watchtower/shared/schemas/harness-auth'
import type { WorkspaceConnectionInspection } from '@watchtower/shared/schemas/workspace-connections'

import type { HarnessAuthSummary } from '@/renderer/features/harnesses/public'
import { type Remote, remoteData } from '@/renderer/platform/lib/remote'

const ACTIVE_AUTH_PHASES: ReadonlySet<HarnessAuthState['phase']> = new Set(['starting', 'waiting', 'verifying'])

export const isAuthActive = (state: HarnessAuthState | null): boolean =>
  state !== null && ACTIVE_AUTH_PHASES.has(state.phase)

export interface HarnessAccount {
  readonly status: 'checking' | 'signed-in' | 'signed-out' | 'unknown'
  readonly label: string | null
}

/** `inspection` is what the picker reads; null when no connection runs the instance. */
export function harnessAccount(
  auth: HarnessAuthState | null,
  inspection: Remote<WorkspaceConnectionInspection> | null,
): HarnessAccount {
  if (auth?.accountPending || inspection?._tag === 'Loading') return { status: 'checking', label: null }
  const facts =
    inspection?._tag === 'Ready' && inspection.staleError !== null ? null : inspection && remoteData(inspection)
  const label = facts?.account?.email ?? facts?.account?.label ?? null
  if (facts?.authentication === 'authenticated') return { status: 'signed-in', label }
  if (facts?.authentication === 'unauthenticated') return { status: 'signed-out', label: null }
  // The agent accepted a sign-in in this app session and reports nothing against it.
  const accepted = auth?.phase === 'succeeded' && auth.methods.some(method => method.id === auth.methodId)
  return { status: accepted ? 'signed-in' : 'unknown', label: null }
}

/** Detection does not ask every agent about its account; the inspection answers for the others. */
export function authenticationLabel(detected: HarnessAuthSummary, account: HarnessAccount): string {
  if (detected.signedIn !== null) return detected.label
  if (account.status === 'signed-in') return account.label ?? 'Signed in'
  return account.status === 'signed-out' ? 'Not signed in' : detected.label
}

/** Falls back to the running or last flow's method when the chosen one is no longer offered. */
export function selectedAuthMethod(state: HarnessAuthState | null, chosenId: string): HarnessAuthMethod | null {
  if (state === null) return null
  const id = state.methods.some(method => method.id === chosenId) ? chosenId : state.methodId
  return state.methods.find(method => method.id === id) ?? null
}

/** Only browser and device-code interactions carry a URL. */
export function interactionUrl(interaction: HarnessAuthInteraction | null): string | null {
  return interaction?.type === 'browser' || interaction?.type === 'deviceCode' ? interaction.url : null
}

export function authStartLabel(
  state: HarnessAuthState,
  method: HarnessAuthMethod | null,
  account: HarnessAccount,
): string | null {
  if (isAuthActive(state)) return null
  const credentials = method?.interaction === 'credentials'
  if (account.status === 'signed-in') return 'Change account'
  if (state.phase === 'failed' || state.phase === 'cancelled') return credentials ? 'Retry connection' : 'Retry sign-in'
  return credentials ? 'Connect' : 'Sign in'
}

export function authAccountDescription(
  state: HarnessAuthState,
  method: HarnessAuthMethod | null,
  account: HarnessAccount,
): string {
  const credentials = method?.interaction === 'credentials'
  if (isAuthActive(state)) {
    if (state.phase === 'starting') return state.message ?? (credentials ? 'Connecting…' : 'Starting sign-in…')
    if (state.phase === 'verifying')
      return credentials ? 'Checking credentials and loading models…' : 'Checking your account…'
    if (state.interaction?.type === 'credentials') return 'Enter your credentials below.'
    if (state.interaction?.type === 'deviceCode') return 'Enter the code in your browser.'
    return 'Finish signing in in your browser.'
  }
  if (account.status === 'checking') return 'Checking your account…'
  if (account.status === 'signed-in') return account.label ? `Signed in as ${account.label}.` : 'Signed in.'
  if (account.status === 'unknown') return 'It is not known whether an account is signed in.'
  return credentials ? 'Connect to load models.' : 'Sign in to use this instance.'
}
