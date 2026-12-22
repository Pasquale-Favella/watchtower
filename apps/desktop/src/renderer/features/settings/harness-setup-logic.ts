import type {
  HarnessAuthInteraction,
  HarnessAuthMethod,
  HarnessAuthState,
} from '@watchtower/shared/schemas/harness-auth'

export const antigravityInstallCommand = (windows: boolean): string =>
  windows
    ? 'irm https://antigravity.google/cli/install.ps1 | iex'
    : 'curl -fsSL https://antigravity.google/cli/install.sh | bash'

export const ANTIGRAVITY_UPDATE_COMMAND = 'agy update'

const ACTIVE_AUTH_PHASES: ReadonlySet<HarnessAuthState['phase']> = new Set(['starting', 'waiting', 'verifying'])

export const isAuthActive = (state: HarnessAuthState | null): boolean =>
  state !== null && ACTIVE_AUTH_PHASES.has(state.phase)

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

export function authStartLabel(state: HarnessAuthState, method: HarnessAuthMethod | null): string | null {
  if (isAuthActive(state)) return null
  const credentials = method?.interaction === 'credentials'
  if (state.signedIn) return 'Change account'
  if (state.phase === 'failed' || state.phase === 'cancelled') return credentials ? 'Retry connection' : 'Retry sign-in'
  return credentials ? 'Connect' : 'Sign in'
}

export function authAccountDescription(state: HarnessAuthState, method: HarnessAuthMethod | null): string {
  const credentials = method?.interaction === 'credentials'
  if (isAuthActive(state)) {
    if (state.phase === 'starting') return state.message ?? (credentials ? 'Connecting…' : 'Starting sign-in…')
    if (state.phase === 'verifying')
      return credentials ? 'Checking credentials and loading models…' : 'Checking your account…'
    if (state.interaction?.type === 'credentials') return 'Enter your credentials below.'
    if (state.interaction?.type === 'deviceCode') return 'Enter the code in your browser.'
    return 'Finish signing in in your browser.'
  }
  if (state.signedIn) return state.account ? `Signed in as ${state.account}.` : 'Signed in.'
  if (state.methods.length === 0) return 'This instance has no in-app sign-in. Sign in with its own tools.'
  return credentials ? 'Connect to load models.' : 'Sign in to use this instance.'
}
