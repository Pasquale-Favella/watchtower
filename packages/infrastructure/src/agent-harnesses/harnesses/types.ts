/**
 * Specs carry no model lists: models and modes are discovered live through the ACP handshake.
 * A new harness is a new spec file, never an edit to the detection core (ADR 0016).
 */

import type { McpServer } from '@agentclientprotocol/sdk'

/** The SDK's own union (stdio | http | sse), so the drivers cannot drift from what it accepts. */
export type AcpMcpServer = McpServer

export interface AcpAdapter {
  kind: 'acp'
  /** Static: the probe adds the scrubbed env (ADR 0012) and the working directory. */
  acpConfig: {
    name: string
    command: string
    args?: string[]
  }
}

export interface DirectAdapter {
  kind: 'direct'
  spawn: {
    command: (ctx: { model: string; harnessCwd: string }) => string
    outputContract: 'text' | 'json' | 'jsonl'
    resume?: boolean
    tokenUsage?: boolean
  }
}

export type HarnessAdapter = AcpAdapter | DirectAdapter

/** A kind without a field still gets a version probe, and an installation Watchtower cannot attribute stays manual. */
export interface HarnessMaintenanceSpec {
  /**
   * The user-installed CLI when it differs from the ACP spawn target (`claude` behind `claude-agent-acp`). Defaults to
   * the spec's first command.
   */
  binary?: string
  /** Defaults to `['--version']`. */
  versionArgs?: string[]
  /** npm package that installs the CLI globally (npm, pnpm, bun and yarn installs). */
  npmPackage?: string
  /** Self-update arguments of a native installer (`['update']` for `claude update`). */
  nativeUpdate?: string[]
  /**
   * Normalized path fragments (lower case, forward slashes) that prove a native install under the user's home
   * directory. Required for `nativeUpdate` to apply.
   */
  nativePathMarkers?: string[]
  /** Where the native updater's latest version is published. Without it that version is unknown. */
  nativeLatest?: 'claude-channel' | 'codex-channel' | 'npm'
  /** The variable naming the home a native install lives in: the part of its path in front of `before`. */
  nativeHome?: { env: string; before: RegExp }
  /** The native updater accepts the version to install as its last argument. */
  nativeUpdateTakesVersion?: boolean
  /** The tool name in the mise registry. Without it an install owned by mise stays manual. */
  miseTool?: string
  /** The Chocolatey package id, for showing its latest version; the update itself stays manual. */
  chocolateyPackage?: string
  /** A later generation with its own package. An older install is never offered an update across the line. */
  nextGeneration?: { major: number; maintenance: HarnessMaintenanceSpec }
}

export interface HarnessSpec {
  kind: string
  displayName: string
  /** Probed on PATH in order; aliases last. */
  commands: string[]
  /**
   * The ACP server ships in `<appRoot>/node_modules` and runs with Node (ELECTRON_RUN_AS_NODE). Used only when PATH has
   * no global copy.
   */
  bundled?: {
    /** Resolved from the app's node_modules. */
    package: string
    /** Key in that package's `bin` map. */
    bin: string
  }
  /**
   * Companion binaries that must also be on PATH, because the ACP server spawns them (`pi-acp` runs `pi --mode rpc`):
   * without them the first run would fail.
   */
  requires?: string[]
  /** Dropped before spawn so the agent uses the host CLI login, not API keys (ADR 0012). */
  scrubEnv: string[]
  /** Interactive sign-in, run by the harness itself. */
  auth?: {
    loginCommand?: string[]
    label?: string
  }
  probeTimeoutMs?: number
  /** Lower means higher priority in the default selection. */
  preference?: number
  /** How the user's own CLI is versioned and updated (ADR 0048). */
  maintenance?: HarnessMaintenanceSpec
  adapter: HarnessAdapter
}
