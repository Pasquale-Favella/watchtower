import type { HarnessMaintenanceSpec, HarnessSpec } from './types.js'

const nativeInstall = {
  nativeUpdate: ['upgrade', '--method', 'curl'],
  nativePathMarkers: ['/.opencode/bin/'],
  nativeLatest: 'npm',
  // The curl installer writes to `$HOME/.opencode/bin`.
  nativeHome: { env: 'HOME', before: /\/\.opencode\/bin\//i },
} satisfies HarnessMaintenanceSpec

/**
 * OpenCode — driven over ACP with its own binary (`opencode acp`); the same
 * executable is both the PATH probe and the spawn target. Model discovery
 * stays native (`opencode models`).
 */
const opencode: HarnessSpec = {
  kind: 'opencode',
  displayName: 'OpenCode',
  commands: ['opencode', 'opencode-ai'],
  scrubEnv: ['OPENAI_API_KEY', 'ANTHROPIC_API_KEY'],
  auth: { loginCommand: ['opencode', 'auth', 'login'] },
  preference: 3,
  maintenance: {
    ...nativeInstall,
    npmPackage: 'opencode-ai',
    // The 1.x updater follows the newest release, which is 2.x; 2.x converts the shared data in place.
    nativeUpdateTakesVersion: true,
    nextGeneration: {
      major: 2,
      maintenance: { ...nativeInstall, npmPackage: '@opencode/cli', miseTool: 'opencode' },
    },
  },
  adapter: {
    kind: 'acp',
    acpConfig: {
      name: 'opencode',
      command: 'opencode',
      args: ['acp'],
    },
  },
}

export default opencode
