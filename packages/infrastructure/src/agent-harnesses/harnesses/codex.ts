import type { HarnessSpec } from './types.js'

/**
 * The base `codex` CLI does not speak ACP, so the `codex-acp` wrapper is bundled with the app. A global copy on PATH
 * wins.
 */
const codex: HarnessSpec = {
  kind: 'codex',
  displayName: 'Codex',
  // Only the spawn target: listing `codex` as an alias would offer runs that fail at spawn.
  commands: ['codex-acp'],
  bundled: {
    package: '@agentclientprotocol/codex-acp',
    bin: 'codex-acp',
  },
  scrubEnv: ['OPENAI_API_KEY'],
  auth: { loginCommand: ['codex', 'login'] },
  preference: 2,
  maintenance: {
    binary: 'codex',
    npmPackage: '@openai/codex',
    nativeUpdate: ['update'],
    nativePathMarkers: ['/packages/standalone/'],
    nativeLatest: 'codex-channel',
    nativeHome: { env: 'CODEX_HOME', before: /\/packages\/standalone\//i },
    miseTool: 'codex',
  },
  adapter: {
    kind: 'acp',
    acpConfig: {
      name: 'codex',
      command: 'codex-acp',
      args: [],
    },
  },
}

export default codex
