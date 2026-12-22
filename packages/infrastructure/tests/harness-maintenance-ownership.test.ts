import { execFileSync } from 'node:child_process'
import { mkdtempSync, rmdirSync, unlinkSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'

import { makeRecordingCommandRunner } from '@watchtower/core/ports/process'
import { HARNESS_UPDATE_OUTPUT_LIMIT } from '@watchtower/shared/schemas/harness-maintenance'
import { describe, expect, it } from '@watchtower/test-support/effect'
import * as Effect from 'effect/Effect'

import claude from '../src/agent-harnesses/harnesses/claude.js'
import { liveMaintenanceHost, type MaintenanceHost } from '../src/agent-harnesses/maintenance/host.js'
import {
  commandForVersion,
  type HarnessLocation,
  MANUAL_REASONS,
} from '../src/agent-harnesses/maintenance/installation.js'
import { lookupLatestVersion } from '../src/agent-harnesses/maintenance/latest.js'
import { resolveMaintenanceLaunch } from '../src/agent-harnesses/maintenance/launcher.js'
import { capTail, makeOutputCollector, outputTail, sanitizeOutput } from '../src/agent-harnesses/maintenance/output.js'
import { resolveInstallation } from '../src/agent-harnesses/maintenance/ownership.js'
import { fakeHost, fakeSources, respond } from './support/maintenance-host.js'

const claudeSpec = claude.maintenance ?? {}

function resolve(
  location: Partial<HarnessLocation> & { commandPath: string },
  hostFacts: Partial<MaintenanceHost> = {},
  answers: Record<string, string> = {},
) {
  return resolveInstallation(
    'claude',
    claudeSpec,
    { realPath: location.commandPath, bundled: false, ...location },
    fakeHost(hostFacts),
  ).pipe(Effect.provide(makeRecordingCommandRunner(respond(answers)).layer))
}

const WIN_NPM = String.raw`C:\Users\u\AppData\Roaming\npm`

describe('harness maintenance ownership', () => {
  it.effect('attributes a Windows npm global install from the shim beside node_modules', () =>
    Effect.gen(function* () {
      const target = String.raw`node_modules\@anthropic-ai\claude-code\cli.js`
      const installation = yield* resolve(
        { commandPath: `${WIN_NPM}\\claude.cmd` },
        {
          platform: 'win32',
          which: command => (command === 'npm' ? 'C:\\tools\\npm.exe' : null),
          readShim: () => `"%_prog%" "%dp0%\\${target}" %*\r\n`,
          exists: path => path === `${WIN_NPM}\\${target}`,
        },
        { 'C:\\tools\\npm.exe prefix -g': `${WIN_NPM}\r\n` },
      )
      expect(installation.ownership).toBe('npm')
      // The default prefix needs no --prefix flag, which keeps paths out of the cmd.exe argv.
      expect(installation.update?.args).toEqual([
        'install',
        '-g',
        '--allow-scripts=@anthropic-ai/claude-code',
        '@anthropic-ai/claude-code@latest',
      ])
      expect(installation.update?.lockKey).toBe('npm-global:c:/users/u/appdata/roaming/npm')
      expect(installation.latest).toMatchObject({ _tag: 'npm', packageName: '@anthropic-ai/claude-code' })
    }),
  )

  it.effect('attributes a Windows npm global whose shim runs a native executable', () =>
    Effect.gen(function* () {
      const target = String.raw`node_modules\@anthropic-ai\claude-code\bin\claude.exe`
      const installation = yield* resolve(
        { commandPath: `${WIN_NPM}\\claude.cmd` },
        {
          platform: 'win32',
          readShim: () => `SET dp0=%~dp0\r\nCALL :find_dp0\r\n"%dp0%\\${target}"   %*\r\n`,
          exists: path => path === `${WIN_NPM}\\${target}`,
        },
      )
      expect(installation).toMatchObject({ ownership: 'npm', latest: { _tag: 'npm', prefix: WIN_NPM } })
    }),
  )

  it.effect('rejects an adjacent npm manifest without a matching shim target', () =>
    Effect.gen(function* () {
      const installation = yield* resolve(
        { commandPath: `${WIN_NPM}\\claude.cmd` },
        {
          platform: 'win32',
          readShim: () => String.raw`node "%dp0%\node_modules\unrelated\cli.js" %*`,
          exists: () => true,
        },
      )
      expect(installation).toMatchObject({ ownership: 'unknown', update: null })
    }),
  )

  it.effect('attributes a POSIX npm global from the real path and passes a non-default prefix', () =>
    Effect.gen(function* () {
      const installation = yield* resolve(
        {
          commandPath: '/opt/node/bin/claude',
          realPath: '/opt/node/lib/node_modules/@anthropic-ai/claude-code/cli.js',
        },
        {},
        { 'npm prefix -g': '/usr/local\n' },
      )
      expect(installation.ownership).toBe('npm')
      expect(installation.update?.args).toEqual([
        'install',
        '-g',
        '--prefix',
        '/opt/node',
        '--allow-scripts=@anthropic-ai/claude-code',
        '@anthropic-ai/claude-code@latest',
      ])
    }),
  )

  it.effect('requires package evidence even for a launcher directly in the global bin', () =>
    Effect.gen(function* () {
      const installation = yield* resolve(
        { commandPath: '/usr/local/bin/claude' },
        {},
        { 'npm prefix -g': '/usr/local' },
      )
      expect(installation.ownership).toBe('unknown')
      expect(installation.update).toBeNull()
    }),
  )

  it.effect('accepts a real path under the package directory of a confirmed npm prefix', () =>
    Effect.gen(function* () {
      const installation = yield* resolve(
        { commandPath: '/custom/bin/claude', realPath: '/custom/node_modules/@anthropic-ai/claude-code/cli.js' },
        {},
        { 'npm prefix -g': '/custom' },
      )
      expect(installation).toMatchObject({ ownership: 'npm', update: { lockKey: 'npm-global:/custom' } })
    }),
  )

  it.effect('uses the pnpm approval flag only from pnpm 10.4', () =>
    Effect.gen(function* () {
      const recent = yield* resolve(
        { commandPath: String.raw`C:\Users\u\AppData\Local\pnpm\claude.cmd` },
        { platform: 'win32', which: command => (command === 'pnpm' ? 'C:\\tools\\pnpm.exe' : null) },
        { 'C:\\tools\\pnpm.exe --version': '10.6.1\n' },
      )
      expect(recent.ownership).toBe('pnpm')
      expect(recent.update?.args).toEqual([
        'add',
        '-g',
        '--allow-build=@anthropic-ai/claude-code',
        '@anthropic-ai/claude-code@latest',
      ])
      expect(recent.update && commandForVersion(recent.update, '2.0.0').display).toBe(
        'pnpm add -g --allow-build=@anthropic-ai/claude-code @anthropic-ai/claude-code@2.0.0',
      )
      const old = yield* resolve(
        { commandPath: '/home/u/.local/share/pnpm/claude' },
        {},
        { 'pnpm --version': '9.15.0' },
      )
      expect(old.update?.args).toEqual(['add', '-g', '@anthropic-ai/claude-code@latest'])
    }),
  )

  it.effect('attributes bun and yarn globals', () =>
    Effect.gen(function* () {
      const bun = yield* resolve({ commandPath: String.raw`C:\Users\u\.bun\bin\claude.exe` }, { platform: 'win32' })
      expect(bun).toMatchObject({
        ownership: 'bun',
        latest: { _tag: 'bun', bunInstall: 'C:\\Users\\u\\.bun' },
        update: { lockKey: 'bun-global', env: { BUN_INSTALL: 'C:\\Users\\u\\.bun' } },
      })
      const yarn = yield* resolve({
        commandPath: '/home/u/.yarn/bin/claude',
        realPath: '/home/u/.config/yarn/global/node_modules/@anthropic-ai/claude-code/cli.js',
      })
      expect(yarn).toMatchObject({ ownership: 'yarn', latest: { _tag: 'yarn' } })
      expect(yarn.update?.args).toEqual(['global', 'add', '@anthropic-ai/claude-code@latest'])
    }),
  )

  it.effect('attributes Homebrew only when brew --prefix owns the keg', () =>
    Effect.gen(function* () {
      const location = {
        commandPath: '/opt/homebrew/bin/claude',
        realPath: '/opt/homebrew/Caskroom/claude-code/1.0.0/claude',
      }
      const owned = yield* resolve(
        location,
        { platform: 'darwin', which: cmd => (cmd === 'brew' ? '/opt/homebrew/bin/brew' : null) },
        { '/opt/homebrew/bin/brew --prefix': '/opt/homebrew\n' },
      )
      expect(owned).toMatchObject({
        ownership: 'brew',
        update: { args: ['upgrade', '--cask', 'claude-code'], lockKey: 'homebrew' },
        latest: { _tag: 'brew', kind: 'cask', name: 'claude-code' },
      })
      const foreign = yield* resolve(
        location,
        { platform: 'darwin', which: cmd => (cmd === 'brew' ? '/usr/local/bin/brew' : null) },
        { '/usr/local/bin/brew --prefix': '/usr/local' },
      )
      expect(foreign).toMatchObject({ ownership: 'manual', update: null, manualReason: MANUAL_REASONS.brewPrefix })
    }),
  )

  it.effect('offers the native self-updater only on its own install path', () =>
    Effect.gen(function* () {
      const exe = String.raw`C:\Users\u\.local\bin\claude.exe`
      const windows = yield* resolve({ commandPath: exe }, { platform: 'win32' })
      expect(windows).toMatchObject({ ownership: 'native', latest: { _tag: 'release' } })
      expect(windows.update).toMatchObject({ executable: exe, args: ['update'], display: 'claude.exe update' })
      const posix = yield* resolve({
        commandPath: '/home/u/.local/bin/claude',
        realPath: '/home/u/.local/share/claude/versions/1.0.0',
      })
      expect(posix.ownership).toBe('native')
    }),
  )

  it.effect('keeps bundled, system-managed and unknown installs manual with a reason', () =>
    Effect.gen(function* () {
      expect(yield* resolve({ commandPath: '/app/node_modules/x/cli.js', bundled: true })).toMatchObject({
        ownership: 'bundled',
        update: null,
        manualReason: 'Updates with Watchtower.',
      })
      expect(
        yield* resolve(
          { commandPath: String.raw`C:\Users\u\AppData\Local\Microsoft\WinGet\Links\claude.exe` },
          { platform: 'win32' },
        ),
      ).toMatchObject({ ownership: 'manual', manualReason: MANUAL_REASONS.winget })
      expect(
        yield* resolve({ commandPath: String.raw`C:\ProgramData\chocolatey\bin\claude.exe` }, { platform: 'win32' }),
      ).toMatchObject({
        manualReason: MANUAL_REASONS.chocolatey,
        manualCommand: 'choco upgrade claude-code',
        latest: { _tag: 'chocolatey', packageName: 'claude-code' },
      })
      expect(yield* resolve({ commandPath: '/nix/store/abc-claude/bin/claude' })).toMatchObject({
        manualReason: MANUAL_REASONS.nix,
      })
      expect(yield* resolve({ commandPath: '/opt/local/bin/claude' }, { platform: 'darwin' })).toMatchObject({
        manualReason: MANUAL_REASONS.macports,
      })
      expect(yield* resolve({ commandPath: '/work/project/node_modules/.bin/claude' })).toMatchObject({
        manualReason: MANUAL_REASONS.project,
      })
      expect(yield* resolve({ commandPath: '/usr/bin/claude' })).toMatchObject({
        ownership: 'unknown',
        update: null,
        manualCommand: 'npm install -g @anthropic-ai/claude-code@latest',
      })
    }),
  )
})

describe('harness maintenance output', () => {
  it('redacts absolute paths and common credential formats on complete lines', () => {
    const raw = '\x1b[31merror\x1b[0m at "C:\\Program Files\\private logs\\npm.log" and sk-ant-short'
    expect(sanitizeOutput(raw)).toBe('error at [path] and [redacted]')
    expect(sanitizeOutput('failed at /opt/custom logs/debug.log')).toBe('failed at [path]')
    expect(sanitizeOutput(String.raw`failed at \\server\share\custom log.txt`)).toBe('failed at [path]')
    const credentials =
      'ghp_example github_pat_example xoxb-example AKIA1234567890ABCDEF Bearer\texample API_KEY="my secret"'
    expect(sanitizeOutput(credentials)).toBe('[redacted] [redacted] [redacted] [redacted] [redacted] [redacted]')
  })

  it('drops partial and oversized lines and caps the sanitized tail in UTF-8 bytes', () => {
    const collector = makeOutputCollector()
    const encoder = new TextEncoder()
    collector.push(encoder.encode('npm error ghp_'))
    expect(collector.tail()).toBe('')
    collector.push(encoder.encode('secret\n'))
    expect(collector.failureLine()).toBe('npm error [redacted]')
    collector.push(encoder.encode('sk-' + 's'.repeat(70_000)))
    collector.push(encoder.encode('secret suffix\n' + '🙂'.repeat(3_000) + '\nunfinished'))
    expect(collector.tail()).not.toMatch(/secret|suffix|unfinished|�/)
    expect(Buffer.byteLength(collector.tail())).toBe(HARNESS_UPDATE_OUTPUT_LIMIT)
    expect(capTail('🙂🙂', 5)).toBe('🙂')
    expect(outputTail('', '')).toBeNull()
  })
})

describe('Windows maintenance launch', () => {
  const npm = String.raw`C:\Program Files\nodejs\npm.cmd`
  const node = String.raw`C:\Program Files\nodejs\node.exe`
  const entry = String.raw`C:\Program Files\nodejs\node_modules\npm\bin\npm-cli.js`
  const prefix = String.raw`C:\global&prefix`
  const lookup = { _tag: 'npm', packageName: 'example', prefix } as const

  it.effect('checks each argument only after resolving the underlying Windows launcher', () =>
    Effect.gen(function* () {
      const facts = fakeHost({ platform: 'win32', which: () => npm })
      expect(resolveMaintenanceLaunch(facts, 'npm', ['install', '-g', '--prefix', prefix])).toBeNull()
      expect(resolveMaintenanceLaunch(facts, 'npm', ['install', 'package\nname'])).toBeNull()
      expect(resolveMaintenanceLaunch(facts, 'npm', ['install', '-g', 'example'])).toEqual({
        executable: 'cmd.exe',
        args: ['/d', '/v:off', '/c', 'call', npm, 'install', '-g', 'example'],
      })
      const sources = fakeSources(respond({}))
      expect(yield* lookupLatestVersion(lookup, '1.0.0', facts).pipe(Effect.provide(sources.layer))).toBeNull()
      expect(sources.calls).toEqual([])
    }),
  )

  it.effect('uses node and npm-cli.js for path arguments when both resolve', () =>
    Effect.gen(function* () {
      const facts = fakeHost({
        platform: 'win32',
        which: command => (command === 'npm' ? npm : null),
        exists: path => path === entry || path === node,
      })
      const sources = fakeSources(() => Effect.succeed({ stdout: '{}', exitCode: 0 }))
      expect(yield* lookupLatestVersion(lookup, '1.0.0', facts).pipe(Effect.provide(sources.layer))).toBe('1.0.0')
      expect(sources.calls[0]).toMatchObject({
        command: node,
        args: [entry, 'outdated', '-g', '--prefix', prefix, '--json', 'example'],
      })
    }),
  )

  it('uses the JS target of an installed pnpm shim', () => {
    const pnpm = 'C:\\npm\\pnpm.cmd'
    const pnpmEntry = 'C:\\npm\\node_modules\\pnpm\\bin\\pnpm.cjs'
    const facts = fakeHost({
      platform: 'win32',
      which: command => (command === 'pnpm' ? pnpm : command === 'node' ? node : null),
      readShim: () => '"%_prog%" "%dp0%\\node_modules\\pnpm\\bin\\pnpm.cjs" %*\r\n',
      exists: path => path === pnpmEntry,
    })
    expect(resolveMaintenanceLaunch(facts, 'pnpm', ['--version'])).toEqual({
      executable: node,
      args: [pnpmEntry, '--version'],
    })
  })

  it.skipIf(process.platform !== 'win32')('passes paths with spaces through the cmd fallback intact', () => {
    const dir = mkdtempSync(join(process.cwd(), 'maintenance shim '))
    const shim = join(dir, 'echo arg.cmd')
    try {
      writeFileSync(shim, '@echo off\r\necho %~1\r\n', 'utf8')
      const value = 'C:\\a path with spaces'
      const launch = resolveMaintenanceLaunch(liveMaintenanceHost(), shim, [value])
      expect(launch).not.toBeNull()
      if (launch) {
        expect(execFileSync(launch.executable, launch.args, { encoding: 'utf8', windowsHide: true }).trim()).toBe(value)
      }
    } finally {
      unlinkSync(shim)
      rmdirSync(dir)
    }
  })
})
