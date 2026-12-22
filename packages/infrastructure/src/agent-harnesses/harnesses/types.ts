/**
 * Harness spec types — the data-driven registry (ADR 0016, reshaped by
 * pathfinder map 47 ticket 49).
 *
 * Each drivable harness gets a single spec file under `agents/harnesses/`
 * exporting a `HarnessSpec`. A central index collects them. The detection
 * core and connection catalog iterate specs generically — a new harness is a
 * new spec file, never an edit to the core module.
 *
 * One harness = ONE agent: the spec carries NO model pick lists. Selectable
 * models/modes are discovered LIVE through the ACP handshake and surfaced
 * progressively by the Workspace drivers.
 *
 * Adapter descriptors: harnesses are driven over the Agent Client Protocol
 * (ACP). A spec's `acpConfig` is the static launch description (the probe
 * adds the scrubbed env (ADR 0012) and the working directory). `direct`
 * remains a placeholder for a future generic raw-CLI driver.
 */

import type { McpServer } from '@agentclientprotocol/sdk'

/** An MCP server attached to the agent's session — the ACP SDK `McpServer`
 *  union (stdio | http | sse), so the drivers can never drift from what the
 *  SDK accepts. */
export type AcpMcpServer = McpServer

export interface AcpAdapter {
  kind: 'acp'
  /** The static launch description a spec owns. */
  acpConfig: {
    /** Human-readable protocol name, e.g. 'claude-code'. */
    name: string
    /** ACP server command to spawn (e.g. 'claude-agent-acp'). */
    command: string
    /** Args passed to the command (e.g. ['--acp'], ['acp']). */
    args?: string[]
  }
}

export interface DirectAdapter {
  kind: 'direct'
  spawn: {
    /** Command template: (ctx) => shell string */
    command: (ctx: { model: string; harnessCwd: string }) => string
    /** Output contract for the raw-CLI driver */
    outputContract: 'text' | 'json' | 'jsonl'
    resume?: boolean
    tokenUsage?: boolean
  }
}

export type HarnessAdapter = AcpAdapter | DirectAdapter

/** Version and update facts for the CLI the user installed. Every field is optional: a kind without one
 *  still gets a version probe, and an installation Watchtower cannot attribute stays manual. */
export interface HarnessMaintenanceSpec {
  /** The user-installed CLI when it differs from the ACP spawn target (`claude` behind `claude-agent-acp`).
   *  Defaults to the spec's first command. */
  binary?: string
  /** Version probe arguments (default `['--version']`). */
  versionArgs?: string[]
  /** npm package that installs the CLI globally (npm, pnpm, bun and yarn installs). */
  npmPackage?: string
  /** Self-update arguments of a native installer (e.g. `['update']` for `claude update`). */
  nativeUpdate?: string[]
  /** Normalized path fragments (lower case, forward slashes) that prove a native install under the
   *  user's home directory, e.g. `/.local/share/claude/`. Required for `nativeUpdate` to apply. */
  nativePathMarkers?: string[]
  /** Where the native updater's latest version is published. Without it that version is unknown. */
  nativeLatest?: 'claude-channel' | 'codex-channel' | 'npm'
  /** The variable naming the home a native install lives in: the part of its path in front of `before`. */
  nativeHome?: { env: string; before: RegExp }
  /** The native updater accepts the version to install as its last argument, and gets the known latest one. */
  nativeUpdateTakesVersion?: boolean
  /** The tool name in the mise registry. Without it an install owned by mise stays manual. */
  miseTool?: string
  /** The Chocolatey package id, for showing its latest version; the update itself stays manual. */
  chocolateyPackage?: string
  /** A later generation with its own package. An older install is never offered an update across the line. */
  nextGeneration?: { major: number; maintenance: HarnessMaintenanceSpec }
}

export interface HarnessSpec {
  /** Canonical tool name — the registry key (claude, opencode, gemini, …) */
  kind: string
  /** Human-readable label shown in the UI */
  displayName: string
  /** CLI names probed on PATH, in order (aliases last) */
  commands: string[]
  /** The ACP server binary ships INSIDE this app's own install — an npm
   *  package with a `bin` entry under `<appRoot>/node_modules` — so detection
   *  resolves it from the app's node_modules (no global install needed) and
   *  the runtime spawns it with Node (ELECTRON_RUN_AS_NODE). Probed only
   *  after PATH; the PATH probe still wins when a global copy exists. */
  bundled?: {
    /** npm package under the app's node_modules that ships the ACP server. */
    package: string
    /** bin name to resolve from that package's package.json `bin` map. */
    bin: string
  }
  /** Companion binaries that must ALSO be on PATH for the harness to be
   *  drivable. A bundled or PATH ACP server may shell out to another CLI at
   *  runtime (e.g. the `pi-acp` adapter spawns the base `pi` binary via
   *  `pi --mode rpc`) — the harness is only reported when every companion is
   *  present, or the first run would fail at spawn. */
  requires?: string[]
  /** Env vars dropped before spawn (host CLI login, no API keys — ADR 0012) */
  scrubEnv: string[]
  /** The harness-owned interactive sign-in command, when one is known. */
  auth?: {
    loginCommand?: string[]
    label?: string
  }
  /** ACP `initialize` deadline for the health probe, for agents that boot slowly (default 15s). */
  probeTimeoutMs?: number
  /** Lower = higher priority in the default selection (ticket 33) */
  preference?: number
  /** Harness Maintenance (ADR 0048): how the user's own CLI is versioned and updated. */
  maintenance?: HarnessMaintenanceSpec
  /** How to construct the harness adapter — discriminated union */
  adapter: HarnessAdapter
}
