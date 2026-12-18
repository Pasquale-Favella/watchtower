import * as nodePath from 'node:path'

import { it } from '@effect/vitest'
import type { HarnessLauncherInput } from '@watchtower/core/ports/harness-launchers'
import {
  ACP_LAUNCH_MESSAGES,
  AcpRegistry,
  AcpRegistryLauncher,
  acpRegistryLauncherLayer,
} from '@watchtower/infrastructure/agent-harnesses/acp-registry/index'
import { AcpRegistryRpcGroup, acpRegistryRpcMessages } from '@watchtower/shared/rpc/acp-registry'
import type { StoredHarnessInstanceConfig } from '@watchtower/shared/schemas/harness-driver-config'
import * as Effect from 'effect/Effect'
import * as Layer from 'effect/Layer'
import * as RpcTest from 'effect/rpc/RpcTest'
import { describe, expect } from 'vitest'

import {
  ACP_REGISTRY_HANDLER_MESSAGES,
  acpRegistryHandlers,
} from '../src/platform/electron/main/rpc/acp-registry-handlers.js'
import { fakeArchive, makeWorld, TOOLS, type WorldOptions } from './acp-registry-fixtures.js'

const ARCHIVE_URL = 'https://downloads.example/solo.tar.gz'
const INDEX = {
  agents: [
    {
      id: 'solo',
      name: 'Solo',
      version: '2.0.0',
      description: '',
      distribution: {
        binary: {
          'linux-x86_64': {
            archive: ARCHIVE_URL,
            cmd: 'solo',
            args: ['serve'],
            env: { SOLO: 'registry', SHARED: 'registry' },
          },
        },
        npx: { package: 'solo-acp@2.0.0', args: ['--stdio'] },
      },
    },
  ],
}

const world = (options: WorldOptions = {}) =>
  makeWorld({ index: INDEX, archives: { [ARCHIVE_URL]: () => ({ body: fakeArchive({ solo: 'bin' }) }) }, ...options })

const input = (
  config: StoredHarnessInstanceConfig,
  environment: Record<string, string> = {},
): HarnessLauncherInput => ({
  instanceId: 'acp-one',
  instance: { driver: 'acp-registry', config },
  environment,
  secrets: {},
})

const launch = (value: HarnessLauncherInput) => Effect.flatMap(AcpRegistryLauncher, launcher => launcher.resolve(value))
const withLauncher = (layer: Layer.Layer<AcpRegistry>) => acpRegistryLauncherLayer.pipe(Layer.provideMerge(layer))
const executable = nodePath.join(TOOLS, 'solo', '2.0.0', 'linux-x86_64', 'solo')

describe('ACP Registry launch resolution', () => {
  it.effect('refuses a Windows wrapper recorded as a binary command before it can start', () => {
    const { layer, memory } = world({ platform: 'win32' })
    const wrapper = nodePath.join(TOOLS, 'solo', '2.0.0', 'windows-x86_64', 'solo.cmd')
    memory.write(wrapper, '@echo off')
    memory.write(
      nodePath.join(TOOLS, 'solo', 'receipt-binary.json'),
      JSON.stringify({
        agentId: 'solo',
        version: '2.0.0',
        distribution: 'binary',
        command: wrapper,
        args: [],
        agentArgs: [],
        env: {},
        installedPath: wrapper,
      }),
    )
    return Effect.gen(function* () {
      const error = yield* Effect.flip(launch(input({ source: 'registry', agentId: 'solo', distribution: 'binary' })))
      expect(error).toMatchObject({ reason: 'unsupported-platform', message: ACP_LAUNCH_MESSAGES.unsupportedWrapper })
    }).pipe(Effect.provide(withLauncher(layer)))
  })

  it.effect('launches a prepared registry agent with distribution env under the instance env', () => {
    const { layer } = world()
    return Effect.gen(function* () {
      yield* Effect.flatMap(AcpRegistry, registry => registry.prepare({ agentId: 'solo' }))
      const resolved = yield* launch(input({ source: 'registry', agentId: 'solo' }, { SHARED: 'instance', TOKEN: 't' }))
      expect(resolved).toEqual({
        command: executable,
        args: ['serve'],
        env: { SOLO: 'registry', SHARED: 'instance', TOKEN: 't' },
        version: '2.0.0',
      })
    }).pipe(Effect.provide(withLauncher(layer)))
  })

  it.effect('honours the instance distribution preference', () => {
    const { layer, memory } = world()
    memory.write('/usr/bin/node', '')
    return Effect.gen(function* () {
      const registry = yield* AcpRegistry
      yield* registry.prepare({ agentId: 'solo' })
      yield* registry.prepare({ agentId: 'solo', distribution: 'npx' })
      const resolved = yield* launch(input({ agentId: 'solo', distribution: 'npx' }))
      expect(resolved.command).toBe(nodePath.join('/usr/bin', 'node'))
      expect(resolved.args.slice(1)).toEqual(['--stdio'])
    }).pipe(Effect.provide(withLauncher(layer)))
  })

  it.effect('reports not-prepared when the agent was never prepared or its files are gone', () => {
    const { layer, memory } = world()
    return Effect.gen(function* () {
      const notPrepared = yield* Effect.flip(launch(input({ source: 'registry', agentId: 'solo' })))
      expect(notPrepared).toMatchObject({ reason: 'not-prepared', message: ACP_LAUNCH_MESSAGES.notPrepared })
      yield* Effect.flatMap(AcpRegistry, registry => registry.prepare({ agentId: 'solo' }))
      memory.files.delete(nodePath.resolve(executable))
      expect((yield* Effect.flip(launch(input({ agentId: 'solo' })))).reason).toBe('not-prepared')
    }).pipe(Effect.provide(withLauncher(layer)))
  })

  it.effect('uses a command override from PATH with the registry arguments', () => {
    const { layer } = world({ commands: { 'my-solo': '/opt/bin/my-solo' } })
    return Effect.gen(function* () {
      yield* Effect.flatMap(AcpRegistry, registry => registry.prepare({ agentId: 'solo' }))
      const resolved = yield* launch(input({ agentId: 'solo', commandPath: 'my-solo' }, { SHARED: 'instance' }))
      expect(resolved).toEqual({
        command: '/opt/bin/my-solo',
        args: ['serve'],
        env: { SOLO: 'registry', SHARED: 'instance' },
      })
      const missing = yield* Effect.flip(launch(input({ agentId: 'solo', commandPath: 'absent' })))
      expect(missing).toMatchObject({ reason: 'not-installed', message: ACP_LAUNCH_MESSAGES.commandMissing })
    }).pipe(Effect.provide(withLauncher(layer)))
  })

  it.effect('launches a local command with its arguments and the instance env', () => {
    const { layer, memory } = world({ commands: { 'local-agent': '/usr/local/bin/local-agent' } })
    memory.write('/opt/agents/custom', '#!/bin/sh', 0o755)
    return Effect.gen(function* () {
      expect(
        yield* launch(input({ source: 'local', commandPath: 'local-agent', commandArgs: ['--acp'] }, { KEY: 'v' })),
      ).toEqual({
        command: '/usr/local/bin/local-agent',
        args: ['--acp'],
        env: { KEY: 'v' },
      })
      const absolute = yield* launch(input({ source: 'local', commandPath: '/opt/agents/custom' }))
      expect(absolute.command).toBe('/opt/agents/custom')
      const unset = yield* Effect.flip(launch(input({ source: 'local' })))
      expect(unset).toMatchObject({ reason: 'invalid-config', message: ACP_LAUNCH_MESSAGES.notConfigured })
      const gone = yield* Effect.flip(launch(input({ source: 'local', commandPath: '/opt/agents/missing' })))
      expect(gone.reason).toBe('not-installed')
    }).pipe(Effect.provide(withLauncher(layer)))
  })

  it.effect('rejects Windows .cmd and .bat wrappers with a fixed message', () => {
    const { layer } = world({
      platform: 'win32',
      commands: { agent: 'C:\\tools\\agent.cmd', other: 'C:\\tools\\other.BAT', native: 'C:\\tools\\native.exe' },
    })
    return Effect.gen(function* () {
      for (const commandPath of ['agent', 'other']) {
        const error = yield* Effect.flip(launch(input({ source: 'local', commandPath })))
        expect(error).toMatchObject({ reason: 'invalid-config', message: ACP_LAUNCH_MESSAGES.windowsWrapper })
      }
      expect(ACP_LAUNCH_MESSAGES.windowsWrapper).toContain('node.exe')
      expect((yield* launch(input({ source: 'local', commandPath: 'native' }))).command).toBe('C:\\tools\\native.exe')
    }).pipe(Effect.provide(withLauncher(layer)))
  })

  it.effect('refuses an instance of another driver and an unset registry agent', () => {
    const { layer } = world()
    return Effect.gen(function* () {
      const other = yield* Effect.flip(launch({ ...input({}), instance: { driver: 'codex' } }))
      expect(other.reason).toBe('invalid-config')
      expect((yield* Effect.flip(launch(input({ source: 'registry' })))).reason).toBe('invalid-config')
    }).pipe(Effect.provide(withLauncher(layer)))
  })
})

describe('ACP Registry handlers', () => {
  const client = (options: WorldOptions = {}) =>
    RpcTest.makeClient(AcpRegistryRpcGroup).pipe(
      Effect.provide(acpRegistryHandlers().pipe(Layer.provide(world(options).layer))),
    )

  it.effect('answers search and prepare over RPC', () =>
    Effect.gen(function* () {
      const rpc = yield* client()
      expect((yield* rpc['acpRegistry:search']({ query: 'solo' })).agents.map(agent => agent.id)).toEqual(['solo'])
      expect(yield* rpc['acpRegistry:prepare']({ agentId: 'solo' })).toMatchObject({ agentId: 'solo', prepared: true })
    }).pipe(Effect.scoped),
  )

  it.effect('maps failures to fixed messages without subprocess or HTTP detail', () =>
    Effect.gen(function* () {
      const offline = yield* client({ route: () => 'network-error' })
      expect(yield* Effect.flip(offline['acpRegistry:search']({ query: '' }))).toMatchObject({
        code: 'fetch-failed',
        message: acpRegistryRpcMessages['fetch-failed'],
      })
      const failing = yield* client({ exitCode: 1 })
      const installFailed = yield* Effect.flip(failing['acpRegistry:prepare']({ agentId: 'solo', distribution: 'npx' }))
      expect(installFailed).toMatchObject({ code: 'install-failed', message: acpRegistryRpcMessages['install-failed'] })
      const noRunner = yield* client({ commands: { npm: null } })
      expect(
        yield* Effect.flip(noRunner['acpRegistry:prepare']({ agentId: 'solo', distribution: 'npx' })),
      ).toMatchObject({
        code: 'unsupported-distribution',
        message: ACP_REGISTRY_HANDLER_MESSAGES['runner-unavailable'],
      })
      expect(yield* Effect.flip(noRunner['acpRegistry:prepare']({ agentId: 'nobody' }))).toMatchObject({
        code: 'not-found',
      })
    }).pipe(Effect.scoped),
  )
})
