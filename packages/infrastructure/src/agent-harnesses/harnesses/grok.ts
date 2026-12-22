import type { HarnessSpec } from './types.js'

const grok: HarnessSpec = {
  kind: 'grok',
  displayName: 'Grok Build',
  commands: ['grok'],
  scrubEnv: ['XAI_API_KEY'],
  preference: 4,
  adapter: {
    kind: 'acp',
    acpConfig: {
      name: 'grok-build',
      command: 'grok',
      args: ['agent', 'stdio'],
    },
  },
}

export default grok
