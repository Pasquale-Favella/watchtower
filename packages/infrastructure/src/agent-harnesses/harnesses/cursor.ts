import type { HarnessSpec } from './types.js'

/** Launch command from the official ACP registry (agent id `cursor`). */
const cursor: HarnessSpec = {
  kind: 'cursor',
  displayName: 'Cursor Agent',
  commands: ['cursor-agent'],
  scrubEnv: ['OPENAI_API_KEY', 'ANTHROPIC_API_KEY'],
  auth: { loginCommand: ['cursor-agent', 'login'] },
  preference: 12,
  maintenance: { nativeUpdate: ['update'], nativePathMarkers: ['/.local/share/cursor-agent/'] },
  adapter: {
    kind: 'acp',
    acpConfig: {
      name: 'cursor',
      command: 'cursor-agent',
      args: ['acp'],
    },
  },
}

export default cursor
