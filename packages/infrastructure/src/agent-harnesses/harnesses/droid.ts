import type { HarnessSpec } from './types.js'

/** Launch command from the official ACP registry (agent id `factory-droid`). */
const droid: HarnessSpec = {
  kind: 'droid',
  displayName: 'Droid',
  commands: ['droid'],
  scrubEnv: ['OPENAI_API_KEY', 'ANTHROPIC_API_KEY'],
  preference: 13,
  adapter: {
    kind: 'acp',
    acpConfig: {
      name: 'factory-droid',
      command: 'droid',
      args: ['exec', '--output-format', 'acp-daemon'],
    },
  },
}

export default droid
