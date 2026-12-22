import type { HarnessSpec } from './types.js'

/** Launch command from the official ACP registry (agent id `kilo`). */
const kiloCode: HarnessSpec = {
  kind: 'kilo-code',
  displayName: 'Kilo Code',
  // `@kilocode/cli` installs the `kilocode` binary; probe exactly what the runtime spawns.
  commands: ['kilocode'],
  scrubEnv: ['ANTHROPIC_API_KEY', 'OPENAI_API_KEY', 'GEMINI_API_KEY'],
  preference: 11,
  maintenance: { npmPackage: '@kilocode/cli' },
  adapter: {
    kind: 'acp',
    acpConfig: {
      name: 'kilo',
      command: 'kilocode',
      args: ['acp'],
    },
  },
}

export default kiloCode
