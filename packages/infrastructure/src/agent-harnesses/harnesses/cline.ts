import type { HarnessSpec } from './types.js'

/** Launch command from the official ACP registry (agent id `cline`). */
const cline: HarnessSpec = {
  kind: 'cline',
  displayName: 'Cline',
  commands: ['cline'],
  scrubEnv: ['ANTHROPIC_API_KEY', 'OPENAI_API_KEY', 'GEMINI_API_KEY'],
  preference: 10,
  maintenance: { npmPackage: 'cline' },
  adapter: {
    kind: 'acp',
    acpConfig: {
      name: 'cline',
      command: 'cline',
      args: ['--acp'],
    },
  },
}

export default cline
