import type { HarnessSpec } from './types.js'

/** Launch command from the official ACP registry (agent id `gemini`). */
const gemini: HarnessSpec = {
  kind: 'gemini',
  displayName: 'Gemini CLI',
  commands: ['gemini'],
  scrubEnv: ['GOOGLE_API_KEY', 'GEMINI_API_KEY'],
  auth: { loginCommand: ['gemini'] },
  preference: 5,
  maintenance: { npmPackage: '@google/gemini-cli' },
  adapter: {
    kind: 'acp',
    acpConfig: {
      name: 'gemini',
      command: 'gemini',
      args: ['--acp'],
    },
  },
}

export default gemini
