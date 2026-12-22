import type { HarnessSpec } from './types.js'

/** Launch command from the official ACP registry (agent id `qwen-code`). */
const qwen: HarnessSpec = {
  kind: 'qwen',
  displayName: 'Qwen Code',
  // Probe exactly what the runtime spawns.
  commands: ['qwen-code'],
  scrubEnv: ['DASHSCOPE_API_KEY', 'QWEN_API_KEY'],
  preference: 7,
  maintenance: { npmPackage: '@qwen-code/qwen-code' },
  adapter: {
    kind: 'acp',
    acpConfig: {
      name: 'qwen-code',
      command: 'qwen-code',
      args: ['--acp', '--experimental-skills'],
    },
  },
}

export default qwen
