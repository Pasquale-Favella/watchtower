export type TerminalEnvironmentSource = Readonly<Record<string, string | undefined>>

/** Launch state a user shell must not inherit: Electron's, and the identity of the terminal that started Watchtower. */
const SCRUBBED_NAMES = new Set([
  'ELECTRON_RUN_AS_NODE',
  'TERM',
  'COLORTERM',
  'TERM_PROGRAM',
  'TERM_PROGRAM_VERSION',
  'TERM_SESSION_ID',
])
const SCRUBBED_PREFIXES = ['ELECTRON_RENDERER_', 'VITE_', 'WATCHTOWER_']

/** Copies the inherited environment without its launch state, then sets what a shell in this terminal needs. */
export function terminalEnvironment(
  source: TerminalEnvironmentSource,
  platform: NodeJS.Platform,
): Record<string, string> {
  const environment: Record<string, string> = {}
  for (const [name, value] of Object.entries(source)) {
    if (value === undefined) continue
    const upper = name.toUpperCase()
    if (SCRUBBED_NAMES.has(upper) || SCRUBBED_PREFIXES.some(prefix => upper.startsWith(prefix))) continue
    environment[name] = value
  }
  environment.TERM = 'xterm-256color'
  environment.COLORTERM = 'truecolor'
  if (platform === 'win32') return environment
  // fish 4.1+ can wait 10 s at startup for the answer to a device query, which the renderer does not give while it
  // restores a snapshot. A user who already chose `query-term` or `no-query-term` keeps that choice.
  const fishFeatures = environment.fish_features
  if (!fishFeatures?.includes('query-term')) {
    environment.fish_features = fishFeatures ? `${fishFeatures},no-query-term` : 'no-query-term'
  }
  // An app started from Finder has no locale, and shells then misread UTF-8 input and output.
  if (platform === 'darwin' && !environment.LC_ALL && !environment.LC_CTYPE && !environment.LANG) {
    environment.LC_CTYPE = 'en_US.UTF-8'
  }
  return environment
}
