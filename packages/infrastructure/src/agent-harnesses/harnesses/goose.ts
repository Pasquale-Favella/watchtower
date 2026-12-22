import type { HarnessSpec } from './types.js'

/** Launch command from the official ACP registry (agent id `goose`). */
const goose: HarnessSpec = {
  kind: 'goose',
  displayName: 'Goose',
  commands: ['goose'],
  scrubEnv: ['ANTHROPIC_API_KEY', 'OPENAI_API_KEY'],
  auth: { loginCommand: ['goose', 'configure'] },
  preference: 6,
  maintenance: { nativeUpdate: ['update'], nativePathMarkers: ['/.local/bin/goose'] },
  adapter: {
    kind: 'acp',
    acpConfig: {
      name: 'goose',
      command: 'goose',
      args: ['acp'],
    },
  },
}

export default goose
