import { makeRecordingCommandRunner } from '@watchtower/core/ports/process'
import { describe, expect, it } from '@watchtower/test-support/effect'
import * as Effect from 'effect/Effect'

import claude from '../src/agent-harnesses/harnesses/claude.js'
import codex from '../src/agent-harnesses/harnesses/codex.js'
import opencode from '../src/agent-harnesses/harnesses/opencode.js'
import type { HarnessSpec } from '../src/agent-harnesses/harnesses/types.js'
import { keepGeneration, maintenanceForVersion } from '../src/agent-harnesses/maintenance/generations.js'
import type { MaintenanceHost } from '../src/agent-harnesses/maintenance/host.js'
import {
  commandForVersion,
  MANUAL_REASONS,
  type HarnessLocation,
} from '../src/agent-harnesses/maintenance/installation.js'
import { resolveInstallation } from '../src/agent-harnesses/maintenance/ownership.js'
import { fakeHost, respond } from './support/maintenance-host.js'

interface Facts {
  readonly host?: Partial<MaintenanceHost>
  readonly answers?: Record<string, string>
  /** The installed version, which picks the generation. */
  readonly version?: string
}

const resolve = (
  spec: HarnessSpec,
  location: Partial<HarnessLocation> & { readonly commandPath: string },
  { host = {}, answers = {}, version = '1.0.0' }: Facts = {},
) =>
  resolveInstallation(
    spec.kind,
    maintenanceForVersion(spec.maintenance ?? {}, version),
    { realPath: location.commandPath, bundled: false, ...location },
    fakeHost(host),
  ).pipe(Effect.provide(makeRecordingCommandRunner(respond(answers)).layer))

describe('native installations', () => {
  it.effect('updates Codex in the home that owns the standalone install', () =>
    Effect.gen(function* () {
      const linux = yield* resolve(codex, {
        commandPath: '/home/u/.local/bin/codex',
        realPath: '/srv/codex-home/packages/standalone/releases/0.1.0/bin/codex',
      })
      expect(linux).toMatchObject({
        ownership: 'native',
        update: { args: ['update'], env: { CODEX_HOME: '/srv/codex-home' } },
        latest: { _tag: 'release', url: 'https://releases.openai.com/codex/channels/latest' },
      })
      const windows = yield* resolve(
        codex,
        {
          commandPath: String.raw`C:\Programs\Codex\bin\codex.exe`,
          realPath: String.raw`C:\Users\u\.codex\packages\standalone\releases\0.1.0\bin\codex.exe`,
        },
        { host: { platform: 'win32' } },
      )
      expect(windows.update?.env).toEqual({ CODEX_HOME: String.raw`C:\Users\u\.codex` })
      const root = yield* resolve(
        codex,
        { commandPath: String.raw`D:\packages\standalone\current\codex.exe` },
        { host: { platform: 'win32' } },
      )
      expect(root.update?.env).toEqual({ CODEX_HOME: 'D:\\' })
    }),
  )

  it.effect('reads the Claude channel of the user', () =>
    Effect.gen(function* () {
      const { latest } = yield* resolve(
        claude,
        { commandPath: '/home/u/.local/bin/claude', realPath: '/home/u/.local/share/claude/versions/2.0.0' },
        {
          host: {
            readText: path => (path === '/home/u/.claude/settings.json' ? '{"autoUpdatesChannel":"stable"}' : null),
          },
        },
      )
      expect(latest).toMatchObject({ url: 'https://downloads.claude.ai/claude-code-releases/stable' })
    }),
  )

  it.effect('keeps OpenCode within its generation', () =>
    Effect.gen(function* () {
      const location = { commandPath: '/srv/oc/.opencode/bin/opencode' }
      const spec = opencode.maintenance ?? {}
      const first = yield* resolve(opencode, location, { version: '1.18.0' })
      expect(first).toMatchObject({
        ownership: 'native',
        update: { env: { HOME: '/srv/oc' } },
        latest: { _tag: 'registry', packageName: 'opencode-ai' },
      })
      const offered = keepGeneration(first, spec, '1.18.0', '1.19.6')
      expect(offered.installation.update && commandForVersion(offered.installation.update, '1.19.6').args).toEqual([
        'upgrade',
        '--method',
        'curl',
        '1.19.6',
      ])
      expect(keepGeneration(first, spec, '1.18.0', '2.6.6')).toMatchObject({
        latestVersion: null,
        installation: { update: null, manualReason: MANUAL_REASONS.generation },
      })
      expect(keepGeneration(first, spec, '1.18.0', null).installation.update).toBeNull()
      expect(keepGeneration(first, spec, null, '1.19.6').installation.update).toBeNull()

      const second = yield* resolve(opencode, location, { version: '2.6.0' })
      expect(second).toMatchObject({
        update: { args: ['upgrade', '--method', 'curl'] },
        latest: { _tag: 'registry', packageName: '@opencode/cli' },
      })
      expect(second.update?.exact).toBeUndefined()
    }),
  )

  it.effect('attributes each OpenCode generation to its own npm package', () =>
    Effect.gen(function* () {
      const location = {
        commandPath: '/usr/local/bin/opencode',
        realPath: '/usr/local/lib/node_modules/@opencode/cli/bin/opencode',
      }
      const second = yield* resolve(opencode, location, { version: '2.6.0' })
      expect(second).toMatchObject({ ownership: 'npm', latest: { packageName: '@opencode/cli' } })
      const first = yield* resolve(opencode, location, { version: '1.19.0' })
      expect(first).toMatchObject({ ownership: 'manual', update: null })
    }),
  )
})

describe('Homebrew', () => {
  const location = {
    commandPath: '/opt/homebrew/bin/claude',
    realPath: '/opt/homebrew/Caskroom/claude-code/1.0.0/claude',
  }
  const keg = '/opt/homebrew/bin/brew'
  const host = { which: () => '/usr/local/wrapper/brew', exists: (path: string) => path === keg }

  it.effect('prefers the brew on PATH and falls back to the one beside the keg', () =>
    Effect.gen(function* () {
      const wrapped = yield* resolve(claude, location, {
        host,
        answers: { '/usr/local/wrapper/brew --prefix': '/opt/homebrew', [`${keg} --prefix`]: '/opt/homebrew' },
      })
      expect(wrapped.update?.executable).toBe('/usr/local/wrapper/brew')
      const fallback = yield* resolve(claude, location, {
        host,
        answers: { '/usr/local/wrapper/brew --prefix': '/usr/local', [`${keg} --prefix`]: '/opt/homebrew' },
      })
      expect(fallback.update?.executable).toBe(keg)
    }),
  )
})

describe('Volta', () => {
  const image = '/home/u/.volta/tools/image/packages/@anthropic-ai/claude-code'
  const location = { commandPath: '/home/u/.volta/bin/claude', realPath: '/home/u/.volta/bin/volta-shim' }

  it.effect('needs both a Volta shim and the package image', () =>
    Effect.gen(function* () {
      expect(yield* resolve(claude, location, { host: { exists: path => path === image } })).toMatchObject({
        ownership: 'volta',
        update: {
          args: ['install', '@anthropic-ai/claude-code@latest'],
          env: { VOLTA_HOME: '/home/u/.volta' },
          lockKey: 'volta',
        },
        latest: { _tag: 'registry' },
      })
      expect((yield* resolve(claude, location)).update).toBeNull()
      const other = { ...location, realPath: '/home/u/tools/claude' }
      expect((yield* resolve(claude, other, { host: { exists: path => path === image } })).update).toBeNull()
    }),
  )

  it.effect('recognises the script Volta writes on Windows', () =>
    Effect.gen(function* () {
      const home = String.raw`C:\Users\u\AppData\Local\Volta`
      const installation = yield* resolve(
        claude,
        { commandPath: `${home}\\bin\\claude.cmd` },
        {
          host: {
            platform: 'win32',
            exists: path => path === `${home}\\tools\\image\\packages\\@anthropic-ai\\claude-code`,
            readShim: () => '@echo off\r\nvolta run %~n0 %*\r\n',
          },
        },
      )
      expect(installation).toMatchObject({ ownership: 'volta', update: { env: { VOLTA_HOME: home } } })
    }),
  )
})

describe('mise', () => {
  const mise = '/usr/bin/mise'
  const data = '/home/u/.local/share/mise'
  const binary = `${data}/installs/claude/2.0.0/claude`
  const shim = { commandPath: `${data}/shims/claude`, realPath: mise }
  const listing = (overrides: object = {}) =>
    JSON.stringify([
      { install_path: `${data}/installs/claude/2.0.0`, requested_version: 'latest', active: true, ...overrides },
    ])
  const facts = (list = listing(), which = binary): Facts => ({
    host: { which: command => (command === 'mise' ? mise : null) },
    answers: {
      [`${mise} which claude`]: which,
      [`${mise} ls --json --installed claude`]: list,
      [`${mise} ls --json --installed`]: `{"npm:@anthropic-ai/claude-code":${list}}`,
    },
  })

  it.effect('upgrades an active latest install behind a shim, by its configured name', () =>
    Effect.gen(function* () {
      expect(yield* resolve(claude, shim, facts())).toMatchObject({
        ownership: 'mise',
        update: { executable: mise, args: ['upgrade', 'npm:@anthropic-ai/claude-code'], lockKey: 'mise' },
        latest: { _tag: 'mise', tool: 'claude' },
      })
    }),
  )

  it.effect('stays manual without proof that an upgrade would move this CLI', () =>
    Effect.gen(function* () {
      const manual = { ownership: 'manual', update: null, manualReason: MANUAL_REASONS.mise }
      expect(yield* resolve(claude, shim, facts(listing({ requested_version: '2.0.0' })))).toMatchObject(manual)
      expect(yield* resolve(claude, shim, facts(listing({ active: false })))).toMatchObject(manual)
      expect(yield* resolve(claude, shim, facts('not json'))).toMatchObject(manual)
      const nodeGlobal = `${data}/installs/node/22.0.0/bin/claude`
      expect(yield* resolve(claude, shim, facts(listing(), nodeGlobal))).toMatchObject(manual)
      expect(yield* resolve(claude, { ...shim, commandPath: `${data}/shims/cc` }, facts())).toMatchObject(manual)
      // mise's own opencode tool follows releases into the next generation.
      const opencodeShim = { commandPath: `${data}/shims/opencode`, realPath: mise }
      expect(yield* resolve(opencode, opencodeShim, facts())).toMatchObject(manual)
    }),
  )

  it.effect('follows the latest link but not a pinned version folder', () =>
    Effect.gen(function* () {
      const linked = { commandPath: `${data}/installs/claude/latest/claude`, realPath: binary }
      expect((yield* resolve(claude, linked, facts())).ownership).toBe('mise')
      expect((yield* resolve(claude, { commandPath: binary }, facts())).update).toBeNull()
    }),
  )

  it.effect("leaves npm globals under mise's Node to npm", () =>
    Effect.gen(function* () {
      const prefix = `${data}/installs/node/22.0.0`
      const installation = yield* resolve(
        claude,
        {
          commandPath: `${prefix}/bin/claude`,
          realPath: `${prefix}/lib/node_modules/@anthropic-ai/claude-code/cli.js`,
        },
        facts(),
      )
      expect(installation).toMatchObject({ ownership: 'npm', latest: { prefix } })
    }),
  )
})

describe('Vite+', () => {
  const location = { commandPath: '/home/u/.local/share/vite-plus/bin/claude' }

  it.effect('updates a global package unless its shims defer to the system', () =>
    Effect.gen(function* () {
      expect(yield* resolve(claude, location)).toMatchObject({
        ownership: 'vite-plus',
        update: { executable: 'vp', args: ['i', '-g', '@anthropic-ai/claude-code'] },
        latest: { _tag: 'registry' },
      })
      const config = '/home/u/.config/vite-plus/config.json'
      const deferred = yield* resolve(claude, location, {
        host: { readText: path => (path === config ? '{"shimMode":"system_first"}' : null) },
      })
      expect(deferred).toMatchObject({ update: null, manualReason: MANUAL_REASONS.vitePlus })
    }),
  )
})
