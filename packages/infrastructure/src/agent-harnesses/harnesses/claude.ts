import type { HarnessSpec } from './types.js'

/**
 * The base `claude` CLI does not speak ACP, so the `claude-agent-acp` wrapper is bundled with the app and reads the
 * CLI's stored login. A global copy on PATH wins.
 */
const claude: HarnessSpec = {
  kind: 'claude',
  displayName: 'Claude Code',
  // Only the spawn target: listing `claude` as an alias would offer runs that fail at spawn.
  commands: ['claude-agent-acp'],
  bundled: {
    package: '@agentclientprotocol/claude-agent-acp',
    bin: 'claude-agent-acp',
  },
  scrubEnv: ['ANTHROPIC_API_KEY'],
  auth: { loginCommand: ['claude', 'auth', 'login'] },
  preference: 1,
  maintenance: {
    binary: 'claude',
    npmPackage: '@anthropic-ai/claude-code',
    nativeUpdate: ['update'],
    nativePathMarkers: ['/.local/bin/claude.exe', '/.local/share/claude/', '/claude/versions/'],
    nativeLatest: 'claude-channel',
    miseTool: 'claude',
    chocolateyPackage: 'claude-code',
  },
  adapter: {
    kind: 'acp',
    acpConfig: {
      name: 'claude-code',
      command: 'claude-agent-acp',
      args: [],
    },
  },
}

export default claude
