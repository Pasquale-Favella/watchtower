import type {
  HarnessAuthInteraction,
  HarnessAuthMethod,
  HarnessAuthState,
} from '@watchtower/shared/schemas/harness-auth'
import type { HarnessInstallState } from '@watchtower/shared/schemas/harness-install'

// ── Managed Runtime install ──────────────────────────────────────────────────

const ACTIVE_INSTALL_PHASES: ReadonlySet<HarnessInstallState['phase']> = new Set([
  'downloading',
  'extracting',
  'verifying',
])

/** An install is running: it can be cancelled and nothing else may start. */
export const isInstallActive = (state: HarnessInstallState | null): boolean =>
  state !== null && ACTIVE_INSTALL_PHASES.has(state.phase)

const megabytes = (bytes: number, digits: number): string => (bytes / 1_000_000).toFixed(digits)

/** The one-line runtime status under the Runtime row. */
export function installStatusText(
  state: HarnessInstallState | null,
  context: { readonly usesCustomBinary: boolean; readonly enabled: boolean },
): string {
  if (state === null) return 'Checking the runtime.'
  if (state.phase === 'downloading')
    return state.totalBytes === null
      ? `Downloading ${megabytes(state.downloadedBytes, 1)} MB.`
      : `Downloading ${megabytes(state.downloadedBytes, 1)} MB of ${megabytes(state.totalBytes, 1)} MB.`
  if (state.phase === 'extracting') return 'Extracting the runtime.'
  if (state.phase === 'verifying') return 'Checking the downloaded runtime.'
  if (state.installedVersion !== null) {
    const update = state.version !== null && state.version !== state.installedVersion
    return update
      ? `Installed, version ${state.installedVersion}. Version ${state.version} is available.`
      : `Installed, version ${state.installedVersion}.`
  }
  if (context.usesCustomBinary)
    return context.enabled ? 'Uses the custom binary path.' : 'The custom binary path has not been checked.'
  if (state.totalBytes !== null && state.totalBytes > 0)
    return `${Math.ceil(state.totalBytes / 1_000_000)} MB download.`
  return 'Not installed.'
}

/** The install button's text, or null when nothing can be started. */
export function installActionLabel(state: HarnessInstallState | null): string | null {
  if (state === null || isInstallActive(state) || !state.canInstall) return null
  if (state.installedVersion !== null)
    return state.version !== null && state.version !== state.installedVersion ? 'Update' : 'Reinstall'
  return state.phase === 'failed' || state.phase === 'cancelled' ? 'Retry installation' : 'Install'
}

/** Download progress as a fraction, or null when the size is unknown. */
export function installProgress(state: HarnessInstallState | null): { value: number; max: number } | null {
  if (state === null || state.phase !== 'downloading' || state.totalBytes === null || state.totalBytes <= 0) return null
  return { value: Math.min(state.downloadedBytes, state.totalBytes), max: state.totalBytes }
}

// ── Sign-in ──────────────────────────────────────────────────────────────────

const ACTIVE_AUTH_PHASES: ReadonlySet<HarnessAuthState['phase']> = new Set(['starting', 'waiting', 'verifying'])

/** A sign-in flow is running: it can be cancelled and a second one cannot start. */
export const isAuthActive = (state: HarnessAuthState | null): boolean =>
  state !== null && ACTIVE_AUTH_PHASES.has(state.phase)

/** The method the next sign-in uses: the chosen one when it is still offered, else the running or last flow's. */
export function selectedAuthMethod(state: HarnessAuthState | null, chosenId: string): HarnessAuthMethod | null {
  if (state === null) return null
  const id = state.methods.some(method => method.id === chosenId) ? chosenId : state.methodId
  return state.methods.find(method => method.id === id) ?? null
}

/** The https URL of a browser or device-code interaction. */
export function interactionUrl(interaction: HarnessAuthInteraction | null): string | null {
  return interaction?.type === 'browser' || interaction?.type === 'deviceCode' ? interaction.url : null
}

/** The sign-in button's text; null while a flow runs. */
export function authStartLabel(state: HarnessAuthState, method: HarnessAuthMethod | null): string | null {
  if (isAuthActive(state)) return null
  const credentials = method?.interaction === 'credentials'
  if (state.signedIn) return 'Change account'
  if (state.phase === 'failed' || state.phase === 'cancelled') return credentials ? 'Retry connection' : 'Retry sign-in'
  return credentials ? 'Connect' : 'Sign in'
}

/** The sentence under the Account row. */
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
