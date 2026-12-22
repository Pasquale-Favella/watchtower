import type { HarnessSpec } from './types.js'

/** Launch command from the official ACP registry (agent id `github-copilot-cli`). */
const copilot: HarnessSpec = {
  kind: 'copilot',
  displayName: 'GitHub Copilot CLI',
  commands: ['copilot'],
  scrubEnv: ['GITHUB_TOKEN', 'GH_TOKEN', 'OPENAI_API_KEY'],
  preference: 9,
  // Cold `copilot --acp` start routinely exceeds the default probe deadline.
  probeTimeoutMs: 30_000,
  maintenance: { npmPackage: '@github/copilot' },
  adapter: {
    kind: 'acp',
    acpConfig: {
      name: 'github-copilot-cli',
      command: 'copilot',
      args: ['--acp'],
    },
  },
}

export default copilot
