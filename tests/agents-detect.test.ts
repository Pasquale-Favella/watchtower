import { describe, expect, it } from 'vitest'

import { detectHarnesses } from '../src/infrastructure/agent-harnesses/detect.js'
import { harnessSpecs } from '../src/infrastructure/agent-harnesses/harnesses/index.js'

/** A commandExists lookup seeded with installed binaries. */
function lookup(installed: string[]): (cmd: string) => string | null {
  const set = new Set(installed)
  return cmd => (set.has(cmd) ? `C:\\bin\\${cmd}.exe` : null)
}

describe('detectHarnesses — registry detection (seam: pure logic)', () => {
  it('reports disabled and invalid overrides without probing them', async () => {
    const lookedUp: string[] = []
    const harnesses = await detectHarnesses({
      specs: harnessSpecs.filter(spec => spec.kind === 'claude' || spec.kind === 'codex'),
      settings: {
        claude: { driver: 'claude', enabled: false },
        codex: { driver: 'codex', config: { binaryPath: '~/missing-codex' } },
      },
      resolveOverride: () => undefined,
      commandExists: name => {
        lookedUp.push(name)
        return null
      },
    })
    // The disabled default is only looked up, so the Providers list can tell it is not on this machine.
    expect(lookedUp).toEqual(['claude-agent-acp'])
    expect(harnesses).toMatchObject([
      { kind: 'claude', bin: '', unavailable: { status: 'disabled', message: 'This Harness is disabled.' } },
      { kind: 'codex', unavailable: { status: 'error', message: 'The configured binary path is not executable.' } },
    ])
  })

  it('names the executable a disabled instance would run when its harness is installed', async () => {
    const harnesses = await detectHarnesses({
      specs: harnessSpecs.filter(spec => spec.kind === 'claude' || spec.kind === 'codex'),
      settings: {
        claude: { driver: 'claude', enabled: false },
        codex: { driver: 'codex', enabled: false, config: { binaryPath: '~/codex' } },
      },
      resolveOverride: path => (path === '~/codex' ? 'C:\\tools\\codex.exe' : undefined),
      commandExists: lookup(['claude-agent-acp']),
    })
    expect(harnesses).toMatchObject([
      { kind: 'claude', bin: 'C:\\bin\\claude-agent-acp.exe', unavailable: { status: 'disabled' } },
      { kind: 'codex', bin: 'C:\\tools\\codex.exe', unavailable: { status: 'disabled' } },
    ])
  })

  it('returns an empty list when no coding-agent CLI is installed', async () => {
    const harnesses = await detectHarnesses({ commandExists: lookup([]) })
    expect(harnesses).toEqual([])
  })

  it('detects Claude Code when its ACP server binary (`claude-agent-acp`) is on PATH', async () => {
    const harnesses = await detectHarnesses({ commandExists: lookup(['claude-agent-acp']) })
    expect(harnesses).toHaveLength(1)
    const claude = harnesses[0]!
    expect(claude).toMatchObject({
      name: 'claude',
      kind: 'claude',
      displayName: 'Claude Code',
      bin: 'C:\\bin\\claude-agent-acp.exe',
    })
    expect(claude.scrubEnv).toContain('ANTHROPIC_API_KEY')
  })

  it('does not report Claude Code when only the base `claude` CLI (not the ACP wrapper) is installed', async () => {
    const harnesses = await detectHarnesses({ commandExists: lookup(['claude']) })
    expect(harnesses).toEqual([])
  })

  it('detects Codex when its ACP server binary (`codex-acp`) is on PATH', async () => {
    const harnesses = await detectHarnesses({ commandExists: lookup(['codex-acp']) })
    expect(harnesses[0]).toMatchObject({ name: 'codex', kind: 'codex', bin: 'C:\\bin\\codex-acp.exe' })
  })

  it("detects a BUNDLED harness (codex) from the app's own node_modules when no global copy is on PATH", async () => {
    const entry = 'C:\\app\\node_modules\\@agentclientprotocol\\codex-acp\\dist\\index.js'
    const harnesses = await detectHarnesses({
      commandExists: lookup([]),
      resolveBundled: spec => (spec.kind === 'codex' ? entry : null),
    })
    expect(harnesses).toHaveLength(1)
    expect(harnesses[0]).toMatchObject({
      name: 'codex',
      kind: 'codex',
      displayName: 'Codex',
      bin: entry,
      bundledEntry: entry,
    })
  })

  it("detects a BUNDLED Claude Code (claude-agent-acp from the app's own node_modules)", async () => {
    const entry = 'C:\\app\\node_modules\\@agentclientprotocol\\claude-agent-acp\\dist\\index.js'
    const harnesses = await detectHarnesses({
      commandExists: lookup([]),
      resolveBundled: spec => (spec.kind === 'claude' ? entry : null),
    })
    expect(harnesses).toHaveLength(1)
    expect(harnesses[0]).toMatchObject({
      name: 'claude',
      kind: 'claude',
      displayName: 'Claude Code',
      bin: entry,
      bundledEntry: entry,
    })
  })

  it('detects a BUNDLED Pi only when the base `pi` CLI is ALSO on PATH (pi-acp shells out to it)', async () => {
    const entry = 'C:\\app\\node_modules\\pi-acp\\dist\\index.js'
    const without = await detectHarnesses({
      commandExists: lookup([]),
      resolveBundled: spec => (spec.kind === 'pi' ? entry : null),
    })
    expect(without).toEqual([])
    const withPi = await detectHarnesses({
      commandExists: lookup(['pi']),
      resolveBundled: spec => (spec.kind === 'pi' ? entry : null),
    })
    expect(withPi).toHaveLength(1)
    expect(withPi[0]).toMatchObject({ name: 'pi', kind: 'pi', displayName: 'Pi', bin: entry, bundledEntry: entry })
  })

  it('does not report Pi when only the `pi-acp` adapter is on PATH without the base `pi` CLI', async () => {
    const harnesses = await detectHarnesses({ commandExists: lookup(['pi-acp']) })
    expect(harnesses).toEqual([])
    const withPi = await detectHarnesses({ commandExists: lookup(['pi-acp', 'pi']) })
    expect(withPi).toHaveLength(1)
    expect(withPi[0]).toMatchObject({ name: 'pi', kind: 'pi', bin: 'C:\\bin\\pi-acp.exe' })
  })

  it('does not resolve bundled harnesses by default (detection stays PATH-pure)', async () => {
    const harnesses = await detectHarnesses({ commandExists: lookup([]) })
    expect(harnesses).toEqual([])
  })

  it('prefers the PATH copy of a harness over its bundled package', async () => {
    const entry = 'C:\\app\\node_modules\\@agentclientprotocol\\codex-acp\\dist\\index.js'
    const harnesses = await detectHarnesses({
      commandExists: lookup(['codex-acp']),
      resolveBundled: spec => (spec.kind === 'codex' ? entry : null),
    })
    expect(harnesses[0]).toMatchObject({ name: 'codex', bin: 'C:\\bin\\codex-acp.exe' })
    expect(harnesses[0]?.bundledEntry).toBeUndefined()
  })

  it('detects OpenCode via either `opencode` or `opencode-ai`', async () => {
    const direct = await detectHarnesses({ commandExists: lookup(['opencode']) })
    const alias = await detectHarnesses({ commandExists: lookup(['opencode-ai']) })
    expect(direct[0]?.name).toBe('opencode')
    expect(alias[0]?.name).toBe('opencode')
    expect(direct[0]?.kind).toBe('opencode')
  })

  it('detects Gemini CLI via its own binary (`gemini`) — same binary speaks ACP', async () => {
    const harnesses = await detectHarnesses({ commandExists: lookup(['gemini']) })
    expect(harnesses[0]).toMatchObject({ name: 'gemini', kind: 'gemini', displayName: 'Gemini CLI' })
    expect(harnessSpecs.find(s => s.kind === 'gemini')?.adapter.kind).toBe('acp')
  })

  it('detects Goose via its own binary (`goose`) — same binary speaks ACP', async () => {
    const harnesses = await detectHarnesses({ commandExists: lookup(['goose']) })
    expect(harnesses[0]).toMatchObject({ name: 'goose', kind: 'goose', displayName: 'Goose' })
    expect(harnessSpecs.find(s => s.kind === 'goose')?.adapter.kind).toBe('acp')
  })

  it('detects GitHub Copilot CLI via `copilot` — reclassified from direct to ACP', async () => {
    const harnesses = await detectHarnesses({ commandExists: lookup(['copilot']) })
    expect(harnesses[0]).toMatchObject({ name: 'copilot', kind: 'copilot', displayName: 'GitHub Copilot CLI' })
    expect(harnessSpecs.find(s => s.kind === 'copilot')?.adapter.kind).toBe('acp')
  })

  it('detects Cursor Agent via `cursor-agent` — standalone agent CLI, not the IDE', async () => {
    const harnesses = await detectHarnesses({ commandExists: lookup(['cursor-agent']) })
    expect(harnesses[0]).toMatchObject({ name: 'cursor', kind: 'cursor', displayName: 'Cursor Agent' })
    expect(harnessSpecs.find(s => s.kind === 'cursor')?.adapter.kind).toBe('acp')
  })

  it('detects every installed harness, keyed by the same tool name as the Provider registry', async () => {
    const harnesses = await detectHarnesses({
      commandExists: lookup(['claude-agent-acp', 'opencode', 'codex-acp', 'gemini', 'goose', 'copilot', 'qwen-code']),
    })
    expect(harnesses.map(h => h.name).sort()).toEqual([
      'claude',
      'codex',
      'copilot',
      'gemini',
      'goose',
      'opencode',
      'qwen',
    ])
  })

  it('reports the auth probe status for a detected harness', async () => {
    const harnesses = await detectHarnesses({
      commandExists: lookup(['claude-agent-acp']),
      authProbe: async () => 'configured',
    })
    expect(harnesses[0]?.authStatus).toBe('configured')
  })

  it('leaves auth status to the managed probe when no detection auth probe is given', async () => {
    const harnesses = await detectHarnesses({ commandExists: lookup(['claude-agent-acp']) })
    expect(harnesses[0]?.authStatus).toBeUndefined()
  })
})

describe('harness spec invariants — registry shape (ADR 0016)', () => {
  it('every ACP spec probes its spawn target first (commands[0] === adapter.command)', () => {
    for (const spec of harnessSpecs) {
      if (spec.adapter.kind === 'acp') {
        expect(spec.commands[0], `${spec.kind}: probe must be the spawn command`).toBe(spec.adapter.acpConfig.command)
      }
    }
  })

  it("a bundled spec's PATH probe name matches its bundled bin name", () => {
    for (const spec of harnessSpecs) {
      if (spec.bundled) {
        expect(spec.commands[0], `${spec.kind}: probe must match the bundled bin`).toBe(spec.bundled.bin)
      }
    }
  })

  it('every spec has a unique kind (registry key)', () => {
    const kinds = harnessSpecs.map(s => s.kind)
    expect(new Set(kinds).size).toBe(kinds.length)
  })

  it('every spec carries a non-empty scrubEnv and a preference', () => {
    for (const spec of harnessSpecs) {
      expect(spec.scrubEnv.length, `${spec.kind}: scrubEnv`).toBeGreaterThan(0)
      expect(spec.preference, `${spec.kind}: preference`).toBeGreaterThan(0)
    }
  })

  it('every spec has a unique preference (deterministic default order, ticket 33)', () => {
    const preferences = harnessSpecs.map(s => s.preference).filter((p): p is number => p !== undefined)
    expect(new Set(preferences).size).toBe(preferences.length)
  })

  it('uses token-only login commands when a spec declares one', () => {
    for (const spec of harnessSpecs) {
      for (const token of spec.auth?.loginCommand ?? []) {
        expect(token, `${spec.kind}: ${token}`).toMatch(/^[A-Za-z0-9._:/-]+$/u)
      }
    }
  })
})
