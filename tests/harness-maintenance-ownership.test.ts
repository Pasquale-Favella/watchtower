import { execFileSync } from 'node:child_process'
import { mkdtempSync, rmdirSync, unlinkSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'

import * as Deferred from 'effect/Deferred'
import * as Duration from 'effect/Duration'
import * as Effect from 'effect/Effect'
import * as Fiber from 'effect/Fiber'
import * as TestClock from 'effect/testing/TestClock'
import { describe, expect, it } from 'vitest'

import { type CommandRun, makeRecordingCommandRunner } from '../src/core/ports/process.js'
import type { HarnessMaintenanceSpec } from '../src/infrastructure/agent-harnesses/harnesses/types.js'
import { liveMaintenanceHost, type MaintenanceHost } from '../src/infrastructure/agent-harnesses/maintenance/host.js'
import {
  lookupLatestVersion,
  makeLatestVersionCache,
} from '../src/infrastructure/agent-harnesses/maintenance/latest.js'
import {
  parseBrewInfo,
  parseBunOutdated,
  parseOutdatedJson,
  parseYarnInfo,
} from '../src/infrastructure/agent-harnesses/maintenance/latest-parsers.js'
import { resolveMaintenanceLaunch } from '../src/infrastructure/agent-harnesses/maintenance/launcher.js'
import {
  capTail,
  makeOutputCollector,
  outputTail,
  sanitizeOutput,
} from '../src/infrastructure/agent-harnesses/maintenance/output.js'
import {
  type HarnessLocation,
  MANUAL_REASONS,
  resolveInstallation,
} from '../src/infrastructure/agent-harnesses/maintenance/ownership.js'
import { compareVersions, parseVersion } from '../src/infrastructure/agent-harnesses/maintenance/versions.js'
import { HARNESS_UPDATE_OUTPUT_LIMIT } from '../src/shared/schemas/harness-maintenance.js'

const claudeSpec: HarnessMaintenanceSpec = {
  binary: 'claude',
  npmPackage: '@anthropic-ai/claude-code',
  nativeUpdate: ['update'],
  nativePathMarkers: ['/.local/bin/claude.exe', '/.local/share/claude/', '/claude/versions/'],
}

function host(overrides: Partial<MaintenanceHost> = {}): MaintenanceHost {
  return {
    platform: 'linux',
    env: {},
    which: () => null,
    realpath: path => path,
    exists: () => false,
    readShim: () => null,
    packageVersion: () => null,
    ...overrides,
  }
}

const respond =
  (answers: Record<string, string>): CommandRun =>
  (command, args) => {
    const answer = answers[[command, ...args].join(' ')]
    return Effect.succeed(answer === undefined ? { stdout: '', exitCode: 1 } : { stdout: answer, exitCode: 0 })
  }

function resolve(
  location: Partial<HarnessLocation> & { commandPath: string },
  hostFacts: Partial<MaintenanceHost> = {},
  answers: Record<string, string> = {},
) {
  const runner = makeRecordingCommandRunner(respond(answers))
  return Effect.runPromise(
    resolveInstallation(
      'claude',
      claudeSpec,
      { realPath: location.commandPath, bundled: false, ...location },
      host(hostFacts),
    ).pipe(Effect.provide(runner.layer)),
  )
}

const WIN_NPM = String.raw`C:\Users\u\AppData\Roaming\npm`

describe('harness maintenance ownership', () => {
  it('attributes a Windows npm global install from the shim beside node_modules', async () => {
    const target = String.raw`node_modules\@anthropic-ai\claude-code\cli.js`
    const installation = await resolve(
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
    expect(installation.update?.args).toEqual(['install', '-g', '@anthropic-ai/claude-code@latest'])
    expect(installation.update?.lockKey).toBe('npm-global:c:/users/u/appdata/roaming/npm')
    expect(installation.latest).toMatchObject({ _tag: 'npm', packageName: '@anthropic-ai/claude-code' })
  })

  it('rejects an adjacent npm manifest without a matching shim target', async () => {
    const installation = await resolve(
      { commandPath: `${WIN_NPM}\\claude.cmd` },
      {
        platform: 'win32',
        readShim: () => String.raw`node "%dp0%\node_modules\unrelated\cli.js" %*`,
        exists: () => true,
      },
    )
    expect(installation).toMatchObject({ ownership: 'unknown', update: null })
  })

  it('attributes a POSIX npm global from the real path and passes a non-default prefix', async () => {
    const installation = await resolve(
      { commandPath: '/opt/node/bin/claude', realPath: '/opt/node/lib/node_modules/@anthropic-ai/claude-code/cli.js' },
      {},
      { 'npm prefix -g': '/usr/local\n' },
    )
    expect(installation.ownership).toBe('npm')
    expect(installation.update?.args).toEqual([
      'install',
      '-g',
      '--prefix',
      '/opt/node',
      '@anthropic-ai/claude-code@latest',
    ])
  })

  it('requires package evidence even for a launcher directly in the global bin', async () => {
    const installation = await resolve({ commandPath: '/usr/local/bin/claude' }, {}, { 'npm prefix -g': '/usr/local' })
    expect(installation.ownership).toBe('unknown')
    expect(installation.update).toBeNull()
  })

  it('accepts a real path under the package directory of a confirmed npm prefix', async () => {
    const installation = await resolve(
      { commandPath: '/custom/bin/claude', realPath: '/custom/node_modules/@anthropic-ai/claude-code/cli.js' },
      {},
      { 'npm prefix -g': '/custom' },
    )
    expect(installation).toMatchObject({ ownership: 'npm', update: { lockKey: 'npm-global:/custom' } })
  })

  it('uses the pnpm approval flag only from pnpm 10.4', async () => {
    const recent = await resolve(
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
    const old = await resolve({ commandPath: '/home/u/.local/share/pnpm/claude' }, {}, { 'pnpm --version': '9.15.0' })
    expect(old.update?.args).toEqual(['add', '-g', '@anthropic-ai/claude-code@latest'])
  })

  it('attributes bun and yarn globals', async () => {
    const bun = await resolve({ commandPath: String.raw`C:\Users\u\.bun\bin\claude.exe` }, { platform: 'win32' })
    expect(bun).toMatchObject({ ownership: 'bun', latest: { _tag: 'bun' }, update: { lockKey: 'bun-global' } })
    const yarn = await resolve({
      commandPath: '/home/u/.yarn/bin/claude',
      realPath: '/home/u/.config/yarn/global/node_modules/@anthropic-ai/claude-code/cli.js',
    })
    expect(yarn).toMatchObject({ ownership: 'yarn', latest: { _tag: 'yarn' } })
    expect(yarn.update?.args).toEqual(['global', 'add', '@anthropic-ai/claude-code@latest'])
  })

  it('attributes Homebrew only when brew --prefix owns the keg', async () => {
    const location = {
      commandPath: '/opt/homebrew/bin/claude',
      realPath: '/opt/homebrew/Caskroom/claude-code/1.0.0/claude',
    }
    const owned = await resolve(
      location,
      { platform: 'darwin', which: cmd => (cmd === 'brew' ? '/opt/homebrew/bin/brew' : null) },
      { '/opt/homebrew/bin/brew --prefix': '/opt/homebrew\n' },
    )
    expect(owned).toMatchObject({
      ownership: 'brew',
      update: { args: ['upgrade', '--cask', 'claude-code'], lockKey: 'homebrew' },
      latest: { _tag: 'brew', kind: 'cask', name: 'claude-code' },
    })
    const foreign = await resolve(
      location,
      { platform: 'darwin', which: cmd => (cmd === 'brew' ? '/usr/local/bin/brew' : null) },
      { '/usr/local/bin/brew --prefix': '/usr/local' },
    )
    expect(foreign).toMatchObject({ ownership: 'manual', update: null, manualReason: MANUAL_REASONS.brewPrefix })
  })

  it('offers the native self-updater only on its own install path', async () => {
    const exe = String.raw`C:\Users\u\.local\bin\claude.exe`
    const windows = await resolve({ commandPath: exe }, { platform: 'win32' })
    expect(windows).toMatchObject({ ownership: 'native', latest: { _tag: 'none' } })
    expect(windows.update).toMatchObject({ executable: exe, args: ['update'], display: 'claude.exe update' })
    const posix = await resolve({
      commandPath: '/home/u/.local/bin/claude',
      realPath: '/home/u/.local/share/claude/versions/1.0.0',
    })
    expect(posix.ownership).toBe('native')
  })

  it('keeps bundled, system-managed and unknown installs manual with a reason', async () => {
    expect(await resolve({ commandPath: '/app/node_modules/x/cli.js', bundled: true })).toMatchObject({
      ownership: 'bundled',
      update: null,
      manualReason: 'Updates with Watchtower.',
    })
    expect(
      await resolve(
        { commandPath: String.raw`C:\Users\u\AppData\Local\Microsoft\WinGet\Links\claude.exe` },
        { platform: 'win32' },
      ),
    ).toMatchObject({ ownership: 'manual', manualReason: MANUAL_REASONS.winget })
    expect(
      await resolve({ commandPath: String.raw`C:\ProgramData\chocolatey\bin\claude.exe` }, { platform: 'win32' }),
    ).toMatchObject({ manualReason: MANUAL_REASONS.chocolatey })
    expect(await resolve({ commandPath: '/nix/store/abc-claude/bin/claude' })).toMatchObject({
      manualReason: MANUAL_REASONS.nix,
    })
    expect(await resolve({ commandPath: '/opt/local/bin/claude' }, { platform: 'darwin' })).toMatchObject({
      manualReason: MANUAL_REASONS.macports,
    })
    expect(await resolve({ commandPath: '/work/project/node_modules/.bin/claude' })).toMatchObject({
      manualReason: MANUAL_REASONS.project,
    })
    expect(await resolve({ commandPath: '/usr/bin/claude' })).toMatchObject({
      ownership: 'unknown',
      update: null,
      manualCommand: 'npm install -g @anthropic-ai/claude-code@latest',
    })
  })
})

describe('harness maintenance latest-version parsing', () => {
  it.each(['npm', 'pnpm'] as const)('requires affirmative version evidence from %s probes', async manager => {
    const packageName = 'example'
    const lookup =
      manager === 'npm'
        ? ({ _tag: manager, prefix: '/usr/local', packageName } as const)
        : ({ _tag: manager, packageName } as const)
    const cases = [
      { stdout: '', exitCode: 1 },
      { stdout: '{}', exitCode: 1 },
      { stdout: '{"error":{"code":"ENOTFOUND"}}', exitCode: 1 },
      { stdout: '{"example":{"latest":"1.2.3"}}', exitCode: 2 },
    ]
    for (const result of cases) {
      const runner = makeRecordingCommandRunner(() => Effect.succeed(result))
      const latest = await Effect.runPromise(
        lookupLatestVersion(lookup, '1.0.0', host()).pipe(Effect.provide(runner.layer)),
      )
      expect(latest).toBeNull()
    }
  })
  it('reads npm/pnpm outdated JSON', () => {
    const pkg = '@openai/codex'
    expect(parseOutdatedJson('{"@openai/codex":{"current":"1.0.0","latest":"1.2.0"}}', pkg)).toEqual({
      _tag: 'newer',
      version: '1.2.0',
    })
    expect(parseOutdatedJson('{}', pkg)).toEqual({ _tag: 'current' })
    expect(parseOutdatedJson('', pkg)).toEqual({ _tag: 'unknown' })
    expect(parseOutdatedJson('{"error":{"code":"ENOTFOUND"}}', pkg)).toEqual({ _tag: 'unknown' })
    expect(parseOutdatedJson('npm WARN garbage', pkg)).toEqual({ _tag: 'unknown' })
  })

  it('reads the bun outdated table and brew info', () => {
    const table = ['| Package | Current | Update | Latest |', '| @openai/codex | 1.0.0 | 1.0.0 | 1.3.0 * |'].join('\n')
    expect(parseBunOutdated(table, '@openai/codex')).toEqual({ _tag: 'newer', version: '1.3.0' })
    expect(parseBunOutdated('', '@openai/codex')).toEqual({ _tag: 'unknown' })
    expect(parseBrewInfo('{"formulae":[{"versions":{"stable":"0.9.1"}}],"casks":[]}', 'formula')).toBe('0.9.1')
    expect(parseBrewInfo('{"formulae":[],"casks":[{"version":"2.0.1,abc"}]}', 'cask')).toBe('2.0.1')
    expect(parseBrewInfo('{"casks":[{"version":"latest"}]}', 'cask')).toBeNull()
  })

  it('parses and compares versions', () => {
    expect(parseVersion('codex-cli 0.46.0\n')).toBe('0.46.0')
    expect(parseVersion('1.0.71 (Claude Code)')).toBe('1.0.71')
    expect(parseVersion('no version')).toBeNull()
    expect(compareVersions('1.2.3', '1.10.0')).toBeLessThan(0)
    expect(compareVersions('2.0.0-beta.1', '2.0.0')).toBeLessThan(0)
    expect(compareVersions('2.0.0', '2.0.0')).toBe(0)
  })
})

describe('harness maintenance latest-version cache', () => {
  it('does not repopulate an invalidated cache with a running lookup', async () => {
    await Effect.runPromise(
      Effect.gen(function* () {
        const cache = yield* makeLatestVersionCache
        const pending = yield* Deferred.make<string>()
        const entered = yield* Deferred.make<undefined>()
        const lookup = Deferred.succeed(entered, undefined).pipe(Effect.andThen(Deferred.await(pending)))
        const fiber = yield* Effect.forkChild(cache.get('key', lookup))
        yield* Deferred.await(entered)
        yield* cache.invalidate()
        yield* Deferred.succeed(pending, '1.0.0')
        expect(yield* Fiber.join(fiber)).toBe('1.0.0')
        expect(yield* cache.get('key', Effect.succeed('2.0.0'))).toBe('2.0.0')
      }),
    )
  })

  it('keeps found answers for an hour, missing ones for a minute, and bypasses on fresh', async () => {
    const counts = { found: 0, missing: 0 }
    const found = Effect.sync(() => {
      counts.found += 1
      return '1.0.0'
    })
    const missing = Effect.sync(() => {
      counts.missing += 1
      return null
    })
    await Effect.runPromise(
      Effect.gen(function* () {
        const cache = yield* makeLatestVersionCache
        yield* cache.get('found', found)
        yield* cache.get('missing', missing)
        yield* TestClock.adjust(Duration.seconds(59))
        yield* cache.get('found', found)
        yield* cache.get('missing', missing)
        expect(counts).toEqual({ found: 1, missing: 1 })
        yield* TestClock.adjust(Duration.seconds(2))
        yield* cache.get('missing', missing)
        expect(counts.missing).toBe(2)
        yield* TestClock.adjust(Duration.minutes(58))
        yield* cache.get('found', found)
        expect(counts.found).toBe(1)
        yield* TestClock.adjust(Duration.minutes(2))
        yield* cache.get('found', found)
        expect(counts.found).toBe(2)
        yield* cache.get('found', found, { fresh: true })
        expect(counts.found).toBe(3)
        yield* cache.invalidate('found')
        yield* cache.get('found', found)
        expect(counts.found).toBe(4)
      }).pipe(Effect.provide(TestClock.layer())),
    )
  })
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

  it('checks each argument only after resolving the underlying Windows launcher', async () => {
    const facts = host({ platform: 'win32', which: () => npm })
    expect(resolveMaintenanceLaunch(facts, 'npm', ['install', '-g', '--prefix', prefix])).toBeNull()
    expect(resolveMaintenanceLaunch(facts, 'npm', ['install', 'package\nname'])).toBeNull()
    expect(resolveMaintenanceLaunch(facts, 'npm', ['install', '-g', 'example'])).toEqual({
      executable: 'cmd.exe',
      args: ['/d', '/v:off', '/c', 'call', npm, 'install', '-g', 'example'],
    })
    const runner = makeRecordingCommandRunner(respond({}))
    expect(
      await Effect.runPromise(lookupLatestVersion(lookup, '1.0.0', facts).pipe(Effect.provide(runner.layer))),
    ).toBeNull()
    expect(runner.calls).toEqual([])
  })

  it('uses node and npm-cli.js for path arguments when both resolve', async () => {
    const facts = host({
      platform: 'win32',
      which: command => (command === 'npm' ? npm : null),
      exists: path => path === entry || path === node,
    })
    const runner = makeRecordingCommandRunner(() => Effect.succeed({ stdout: '{}', exitCode: 0 }))
    const latest = await Effect.runPromise(
      lookupLatestVersion(lookup, '1.0.0', facts).pipe(Effect.provide(runner.layer)),
    )
    expect(latest).toBe('1.0.0')
    expect(runner.calls[0]).toMatchObject({
      command: node,
      args: [entry, 'outdated', '-g', '--prefix', prefix, '--json', 'example'],
    })
  })

  it('uses the JS target of an installed pnpm shim', () => {
    const pnpm = 'C:\\npm\\pnpm.cmd'
    const pnpmEntry = 'C:\\npm\\node_modules\\pnpm\\bin\\pnpm.cjs'
    const facts = host({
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

  it('reads a Yarn Classic metadata response and treats failure as unknown', async () => {
    const yarn = { _tag: 'yarn', packageName: 'example' } as const
    const stdout = '{"type":"inspect","data":"1.2.3"}\n'
    expect(parseYarnInfo(stdout)).toBe('1.2.3')
    for (const exitCode of [0, 1]) {
      const runner = makeRecordingCommandRunner(() => Effect.succeed({ stdout, exitCode }))
      const latest = await Effect.runPromise(
        lookupLatestVersion(yarn, '1.0.0', host()).pipe(Effect.provide(runner.layer)),
      )
      expect(latest).toBe(exitCode === 0 ? '1.2.3' : null)
      expect(runner.calls[0]).toMatchObject({ command: 'yarn', args: ['info', 'example', 'version', '--json'] })
    }
  })
})
