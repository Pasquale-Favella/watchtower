import * as nodePath from 'node:path'

import { it } from '@effect/vitest'
import * as Effect from 'effect/Effect'
import * as Layer from 'effect/Layer'
import * as TestClock from 'effect/testing/TestClock'
import { describe, expect } from 'vitest'

import { HarnessSettingsStore } from '../src/core/ports/harness-settings.js'
import { ACP_REGISTRY_INDEX_URL, AcpRegistry } from '../src/infrastructure/agent-harnesses/acp-registry/index.js'
import { decodeAcpRegistryIndex } from '../src/infrastructure/agent-harnesses/acp-registry/registry-index.js'
import { harnessSettingsMemoryLayer } from '../src/platform/electron/main/harness-settings-store.js'
import {
  CACHE_FILE,
  fakeArchive,
  makeMemoryFileSystem,
  makeWorld,
  sha256,
  TOOLS,
  type WorldOptions,
} from './acp-registry-fixtures.js'

const ALPHA_ARCHIVE_URL = 'https://downloads.example/alpha-1.0.0-linux.tar.gz'
const alphaArchive = fakeArchive({ 'bin/alpha': '#!/bin/sh' })

const agent = (fields: Record<string, unknown>) => ({ version: '1.0.0', description: '', ...fields })

const INDEX = {
  version: '1',
  agents: [
    agent({
      id: 'alpha-agent',
      name: 'Alpha Agent',
      authors: ['Acme'],
      website: 'http://insecure.example',
      repository: 'https://github.example/alpha',
      distribution: {
        binary: {
          'linux-x86_64': {
            archive: ALPHA_ARCHIVE_URL,
            cmd: './bin/alpha',
            sha256: sha256(alphaArchive),
            args: ['acp'],
            env: { ALPHA_MODE: 'acp', SHARED: 'registry' },
          },
          'windows-x86_64': { archive: 'https://downloads.example/alpha.zip', cmd: 'alpha.exe' },
        },
      },
    }),
    agent({
      id: 'beta',
      name: 'Beta Coder',
      description: 'An agent for code',
      distribution: { npx: { package: '@scope/beta-acp@1.2.0', args: ['--acp'] } },
    }),
    agent({ id: 'gamma', name: 'Gamma', authors: ['Agent Smith'], distribution: { uvx: { package: 'gamma==0.3.0' } } }),
    agent({
      id: 'mac-only',
      name: 'Mac Agent',
      distribution: { binary: { 'darwin-aarch64': { archive: 'https://downloads.example/mac.tar.gz', cmd: 'mac' } } },
    }),
    agent({ id: 'broken', distribution: {} }),
    agent({
      id: 'plain-http',
      name: 'Plain',
      distribution: { binary: { 'linux-x86_64': { archive: 'http://downloads.example/p.tar.gz', cmd: 'p' } } },
    }),
  ],
}

const world = (options: WorldOptions = {}) =>
  makeWorld({
    index: INDEX,
    archives: { [ALPHA_ARCHIVE_URL]: () => ({ body: alphaArchive }) },
    ...options,
  })

const searchIds = (query: string) =>
  Effect.flatMap(AcpRegistry, registry => registry.search({ query })).pipe(
    Effect.map(result => result.agents.map(entry => entry.id)),
  )

describe('ACP Registry index', () => {
  it('decodes agents leniently, drops invalid entries and non-https links', () => {
    const index = decodeAcpRegistryIndex(JSON.stringify(INDEX))
    expect(index?.agents.map(entry => entry.id)).toEqual(['alpha-agent', 'beta', 'gamma', 'mac-only', 'plain-http'])
    expect(index?.discarded).toBe(1)
    const alpha = index?.agents[0]
    expect(alpha?.website).toBeNull()
    expect(alpha?.repository).toBe('https://github.example/alpha')
    expect(index?.agents.find(entry => entry.id === 'plain-http')?.binary).toEqual({})
    expect(decodeAcpRegistryIndex('not json')).toBeUndefined()
  })

  it.effect('ranks exact, prefix, token, author and description matches in order', () => {
    const { layer } = world()
    return Effect.gen(function* () {
      expect(yield* searchIds('agent')).toEqual(['alpha-agent', 'gamma', 'beta'])
      expect(yield* searchIds('gamma')).toEqual(['gamma'])
      expect(yield* searchIds('al')).toEqual(['alpha-agent'])
      expect(yield* searchIds('')).toEqual(['alpha-agent', 'beta', 'gamma'])
    }).pipe(Effect.provide(layer))
  })

  it.effect('reports the distribution and integrity it would use', () => {
    const { layer } = world()
    return Effect.gen(function* () {
      const registry = yield* AcpRegistry
      const { agents } = yield* registry.search({ query: '' })
      expect(agents.map(entry => [entry.id, entry.distribution, entry.integrity])).toEqual([
        ['alpha-agent', 'binary', 'sha256'],
        ['beta', 'npx', 'https-only'],
        ['gamma', 'uvx', 'https-only'],
      ])
    }).pipe(Effect.provide(layer))
  })

  it.effect('filters by platform target', () => {
    const mac = world({ platform: 'darwin', arch: 'arm64' })
    const windowsArm = world({ platform: 'win32', arch: 'arm64' })
    return Effect.gen(function* () {
      expect(yield* searchIds('').pipe(Effect.provide(mac.layer))).toEqual(['beta', 'gamma', 'mac-only'])
      // Windows on Arm falls back to the x86_64 build.
      expect(yield* searchIds('alpha').pipe(Effect.provide(windowsArm.layer))).toEqual(['alpha-agent'])
    })
  })

  it.effect('drops npx and uvx agents when npm or uv is not on PATH', () => {
    const { layer } = world({ commands: { npm: null, uv: null } })
    return searchIds('').pipe(
      Effect.map(ids => expect(ids).toEqual(['alpha-agent'])),
      Effect.provide(layer),
    )
  })

  it.effect('reuses a fetched index for five minutes and caches it on disk', () => {
    const { layer, http, memory } = world()
    return Effect.gen(function* () {
      yield* searchIds('')
      yield* TestClock.adjust('4 minutes')
      yield* searchIds('')
      expect(http.calls.filter(url => url === ACP_REGISTRY_INDEX_URL)).toHaveLength(1)
      expect(JSON.parse(memory.read(CACHE_FILE)).agents).toHaveLength(INDEX.agents.length)
      yield* TestClock.adjust('1 minute')
      yield* searchIds('')
      expect(http.calls.filter(url => url === ACP_REGISTRY_INDEX_URL)).toHaveLength(2)
    }).pipe(Effect.provide(layer))
  })

  it.effect('falls back to the disk cache when the network fails', () => {
    const memory = makeMemoryFileSystem()
    memory.write(CACHE_FILE, JSON.stringify(INDEX))
    const offline = world({ memory, route: () => 'network-error' })
    return searchIds('gamma').pipe(
      Effect.map(ids => expect(ids).toEqual(['gamma'])),
      Effect.provide(offline.layer),
    )
  })

  it.effect('fails with fetch-failed offline without a cache, and invalid-index on a bad or oversized document', () => {
    const offline = world({ route: () => 'network-error' })
    const garbage = world({ route: () => ({ body: '{"agents": 3}' }) })
    const tooLarge = world({ route: () => ({ body: 'x'.repeat(4 * 1024 * 1024 + 1) }) })
    return Effect.gen(function* () {
      const flip = (layer: typeof offline.layer) => Effect.flip(searchIds('')).pipe(Effect.provide(layer))
      expect((yield* flip(offline.layer)).reason).toBe('fetch-failed')
      expect((yield* flip(garbage.layer)).reason).toBe('invalid-index')
      expect((yield* flip(tooLarge.layer)).reason).toBe('invalid-index')
    })
  })
})

describe('ACP Registry prepare', () => {
  const executable = nodePath.join(TOOLS, 'alpha-agent', '1.0.0', 'linux-x86_64', 'bin', 'alpha')

  it.effect('downloads, verifies, extracts and publishes a binary agent', () => {
    const { layer, memory, commands } = world()
    return Effect.gen(function* () {
      const registry = yield* AcpRegistry
      const prepared = yield* registry.prepare({ agentId: 'alpha-agent' })
      expect(prepared).toEqual({
        agentId: 'alpha-agent',
        version: '1.0.0',
        distribution: 'binary',
        integrity: 'sha256',
        prepared: true,
      })
      expect(memory.exists(executable)).toBe(true)
      expect(memory.modes.get(executable)).toBe(0o755)
      expect(commands.calls.map(call => call.args[0])).toEqual(['-tzf', '-xzf'])
      // No staging directory or lock is left behind.
      expect(memory.list(nodePath.join(TOOLS, 'alpha-agent')).filter(file => /staging|[.]lock$/.test(file))).toEqual([])
      const receipt = JSON.parse(memory.read(nodePath.join(TOOLS, 'alpha-agent', 'receipt-binary.json')))
      expect(receipt).toMatchObject({
        command: executable,
        args: ['acp'],
        env: { ALPHA_MODE: 'acp', SHARED: 'registry' },
      })
    }).pipe(Effect.provide(layer))
  })

  it.effect('rejects a download whose sha256 does not match', () => {
    const { layer, memory } = world({
      archives: { [ALPHA_ARCHIVE_URL]: () => ({ body: fakeArchive({ 'bin/alpha': 'tampered' }) }) },
    })
    return Effect.gen(function* () {
      const error = yield* Effect.flip(
        Effect.flatMap(AcpRegistry, registry => registry.prepare({ agentId: 'alpha-agent' })),
      )
      expect(error.reason).toBe('integrity-failed')
      expect(memory.exists(executable)).toBe(false)
      expect(memory.exists(nodePath.join(TOOLS, 'alpha-agent', 'receipt-binary.json'))).toBe(false)
    }).pipe(Effect.provide(layer))
  })

  it.effect('rejects archives with absolute or parent paths before extracting', () => {
    const unsafe = (listing: string) => {
      const archive = fakeArchive({ 'bin/alpha': '#!/bin/sh' }, listing)
      const index = {
        agents: [
          {
            ...INDEX.agents[0],
            distribution: { binary: { 'linux-x86_64': { archive: ALPHA_ARCHIVE_URL, cmd: 'bin/alpha' } } },
          },
        ],
      }
      return world({ index, archives: { [ALPHA_ARCHIVE_URL]: () => ({ body: archive }) } })
    }
    return Effect.gen(function* () {
      for (const listing of ['bin/alpha\n../escape', '/etc/passwd', 'C:/Windows/evil.exe']) {
        const { layer, memory, commands } = unsafe(listing)
        const error = yield* Effect.flip(
          Effect.flatMap(AcpRegistry, registry => registry.prepare({ agentId: 'alpha-agent' })),
        ).pipe(Effect.provide(layer))
        expect(error.reason).toBe('unsafe-archive')
        expect(commands.calls.some(call => call.args[0] === '-xzf')).toBe(false)
        expect(memory.exists(executable)).toBe(false)
      }
    })
  })

  it.effect('rejects an executable that resolves outside its install directory', () => {
    const { layer, memory } = world()
    return Effect.gen(function* () {
      memory.write(executable, '#!/bin/sh', 0o755)
      memory.write('/elsewhere/alpha', '#!/bin/sh', 0o755)
      memory.links.set(nodePath.resolve(executable), nodePath.resolve('/elsewhere/alpha'))
      const error = yield* Effect.flip(
        Effect.flatMap(AcpRegistry, registry => registry.prepare({ agentId: 'alpha-agent' })),
      )
      expect(error.reason).toBe('unsafe-archive')
    }).pipe(Effect.provide(layer))
  })

  it.effect('installs npx agents into a managed prefix with the exact version and records a receipt', () => {
    const { layer, memory, commands } = world()
    memory.write('/usr/bin/node', '')
    return Effect.gen(function* () {
      const registry = yield* AcpRegistry
      const prepared = yield* registry.prepare({ agentId: 'beta' })
      expect(prepared.distribution).toBe('npx')
      const prefix = nodePath.join(TOOLS, 'beta', '1.0.0', 'npm')
      expect(commands.calls[0]?.args).toEqual([
        'install',
        '--global',
        '--prefix',
        prefix,
        '--no-audit',
        '--no-fund',
        '--loglevel=error',
        '@scope/beta-acp@1.2.0',
      ])
      const receipt = JSON.parse(memory.read(nodePath.join(TOOLS, 'beta', 'receipt-npx.json')))
      const script = nodePath.join(prefix, 'lib', 'node_modules', '@scope', 'beta-acp', 'dist', 'cli.js')
      // node beside npm is preferred over another node on PATH.
      expect(receipt).toMatchObject({
        command: nodePath.join('/usr/bin', 'node'),
        args: [script, '--acp'],
        installedPath: script,
      })
    }).pipe(Effect.provide(layer))
  })

  it.effect('installs uvx agents with a managed tool directory', () => {
    const { layer, memory, commands } = world()
    return Effect.gen(function* () {
      yield* Effect.flatMap(AcpRegistry, registry => registry.prepare({ agentId: 'gamma' }))
      const root = nodePath.join(TOOLS, 'gamma', '1.0.0', 'python')
      expect(commands.calls[0]?.options.env).toEqual({ UV_TOOL_DIR: root, UV_TOOL_BIN_DIR: nodePath.join(root, 'bin') })
      expect(JSON.parse(memory.read(nodePath.join(TOOLS, 'gamma', 'receipt-uvx.json'))).command).toBe(
        nodePath.join(root, 'bin', 'gamma'),
      )
    }).pipe(Effect.provide(layer))
  })

  it.effect('fails with install-failed when the package manager exits non-zero', () => {
    const { layer } = world({ exitCode: 1 })
    return Effect.flip(Effect.flatMap(AcpRegistry, registry => registry.prepare({ agentId: 'gamma' }))).pipe(
      Effect.map(error => {
        expect(error.reason).toBe('install-failed')
        expect(error.detail).not.toContain('secret')
      }),
      Effect.provide(layer),
    )
  })

  it.effect('reports not-found and unsupported distributions', () => {
    const { layer } = world()
    return Effect.gen(function* () {
      const registry = yield* AcpRegistry
      expect((yield* Effect.flip(registry.prepare({ agentId: 'missing' }))).reason).toBe('not-found')
      expect((yield* Effect.flip(registry.prepare({ agentId: 'mac-only' }))).reason).toBe('unsupported-distribution')
      expect((yield* Effect.flip(registry.prepare({ agentId: 'alpha-agent', distribution: 'npx' }))).reason).toBe(
        'unsupported-distribution',
      )
    }).pipe(Effect.provide(layer))
  })
})

describe('ACP Registry uninstall', () => {
  const settingsWith = (agentId: string, source: 'registry' | 'local') =>
    Layer.effectDiscard(
      Effect.flatMap(HarnessSettingsStore, store =>
        store.apply({
          _tag: 'create',
          instanceId: 'acp-work',
          instance: { driver: 'acp-registry', config: { source, agentId } },
        }),
      ).pipe(Effect.orDie),
    ).pipe(Layer.provideMerge(harnessSettingsMemoryLayer()))

  it.effect('refuses while a registry instance references the agent', () => {
    const { layer, memory } = world({ settings: settingsWith('alpha-agent', 'registry') })
    return Effect.gen(function* () {
      const registry = yield* AcpRegistry
      yield* registry.prepare({ agentId: 'alpha-agent' })
      const error = yield* Effect.flip(registry.uninstall({ agentId: 'alpha-agent' }))
      expect(error.reason).toBe('in-use')
      expect(memory.exists(nodePath.join(TOOLS, 'alpha-agent'))).toBe(true)
    }).pipe(Effect.provide(layer))
  })

  it.effect('ignores local instances, honours the prepared reservation, then removes everything', () => {
    const { layer, memory } = world({ settings: settingsWith('alpha-agent', 'local') })
    return Effect.gen(function* () {
      const registry = yield* AcpRegistry
      yield* registry.prepare({ agentId: 'alpha-agent' })
      expect(yield* registry.uninstall({ agentId: 'alpha-agent' })).toEqual({ agentId: 'alpha-agent', removed: false })
      yield* TestClock.adjust('31 seconds')
      expect(yield* registry.uninstall({ agentId: 'alpha-agent' })).toEqual({ agentId: 'alpha-agent', removed: true })
      expect(memory.list(nodePath.join(TOOLS, 'alpha-agent'))).toEqual([])
      expect(yield* registry.uninstall({ agentId: 'alpha-agent' })).toEqual({ agentId: 'alpha-agent', removed: false })
    }).pipe(Effect.provide(layer))
  })
})
