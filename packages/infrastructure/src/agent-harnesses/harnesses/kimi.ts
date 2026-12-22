import type { HarnessSpec } from './types.js'

/** Launch command from the official ACP registry (agent id `kimi`). */
const kimi: HarnessSpec = {
  kind: 'kimi',
  displayName: 'Kimi CLI',
  commands: ['kimi'],
  scrubEnv: ['MOONSHOT_API_KEY'],
  preference: 8,
  adapter: {
    kind: 'acp',
    acpConfig: {
      name: 'kimi',
      command: 'kimi',
      args: ['acp'],
    },
  },
}

export default kimi
