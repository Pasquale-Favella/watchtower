import type { HarnessSpec } from '@/infrastructure/agent-harnesses/harnesses/types.js'

/**
 * Kilo Code — the open-source agent with a standalone CLI. Speaks ACP with
 * its own binary (`@kilocode/cli acp`, installed as `kilocode`/`kilo`); the
 * same executable is both the PATH probe and the spawn target. Launch
 * command verified from the official ACP registry (agent id `kilo`).
 */
const kiloCode: HarnessSpec = {
  kind: 'kilo-code',
  displayName: 'Kilo Code',
  // The `@kilocode/cli` package installs the `kilocode` binary; probe the
  // SPAWN TARGET only — a harness is only reported drivable when the binary
  // the runtime actually spawns is on PATH.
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
