import { describe, expect, it } from '@watchtower/test-support/effect'
import * as Deferred from 'effect/Deferred'
import * as Duration from 'effect/Duration'
import * as Effect from 'effect/Effect'
import * as Fiber from 'effect/Fiber'
import * as TestClock from 'effect/testing/TestClock'

import { refreshHomebrew } from '../src/agent-harnesses/maintenance/homebrew.js'
import type { MaintenanceHost } from '../src/agent-harnesses/maintenance/host.js'
import type { LatestLookup } from '../src/agent-harnesses/maintenance/installation.js'
import { lookupLatestVersion } from '../src/agent-harnesses/maintenance/latest.js'
import { makeLatestVersionCache } from '../src/agent-harnesses/maintenance/latest-cache.js'
import {
  parseBrewInfo,
  parseBunOutdated,
  parseChocolateySearch,
  parseNpmView,
  parseOutdatedJson,
  parseYarnInfo,
} from '../src/agent-harnesses/maintenance/latest-parsers.js'
import { claudeUpdateChannel } from '../src/agent-harnesses/maintenance/native-release.js'
import { compareVersions, parseVersion } from '../src/agent-harnesses/maintenance/versions.js'
import { fakeHost, fakeSources, respond } from './support/maintenance-host.js'

const NPM_VIEW = 'npm view --global --json example@latest version'
const lookupWith = (lookup: LatestLookup, sources: ReturnType<typeof fakeSources>) =>
  lookupLatestVersion(lookup, '1.0.0', fakeHost()).pipe(Effect.provide(sources.layer))

describe('harness maintenance latest-version lookup', () => {
  it.effect.each(['npm', 'pnpm'] as const)('requires affirmative version evidence from %s probes', manager =>
    Effect.gen(function* () {
      const packageName = 'example'
      const lookup: LatestLookup =
        manager === 'npm' ? { _tag: manager, prefix: '/usr/local', packageName } : { _tag: manager, packageName }
      const cases = [
        { stdout: '', exitCode: 1 },
        { stdout: '{}', exitCode: 1 },
        { stdout: '{"error":{"code":"ENOTFOUND"}}', exitCode: 1 },
        { stdout: '{"example":{"latest":"1.2.3"}}', exitCode: 2 },
      ]
      for (const result of cases) {
        expect(
          yield* lookupWith(
            lookup,
            fakeSources(() => Effect.succeed(result)),
          ),
        ).toBeNull()
      }
    }),
  )

  it.effect('falls back to npm view when pnpm, bun or Yarn has no answer', () =>
    Effect.gen(function* () {
      const lookups: LatestLookup[] = [
        { _tag: 'pnpm', packageName: 'example' },
        { _tag: 'bun', packageName: 'example', bunInstall: '/home/u/.bun' },
        { _tag: 'yarn', packageName: 'example' },
        { _tag: 'registry', packageName: 'example' },
      ]
      for (const lookup of lookups) {
        expect(yield* lookupWith(lookup, fakeSources(respond({ [NPM_VIEW]: '"1.4.0"\n' })))).toBe('1.4.0')
        expect(yield* lookupWith(lookup, fakeSources(respond({})))).toBeNull()
      }
    }),
  )

  it.effect('prefers the answer of the owning manager over the registry', () =>
    Effect.gen(function* () {
      const bun = fakeSources(
        respond({ 'bun outdated -g example': '| example | 1.0.0 | 1.0.0 | 1.3.0 |', [NPM_VIEW]: '"1.4.0"' }),
      )
      expect(yield* lookupWith({ _tag: 'bun', packageName: 'example', bunInstall: '/home/u/.bun' }, bun)).toBe('1.3.0')
      expect(bun.calls).toHaveLength(1)
      expect(bun.calls[0]?.options).toMatchObject({ env: { BUN_INSTALL: '/home/u/.bun', FORCE_COLOR: '0' } })
      const yarn = fakeSources(respond({ 'yarn info example version --json': '{"type":"inspect","data":"1.2.3"}\n' }))
      expect(yield* lookupWith({ _tag: 'yarn', packageName: 'example' }, yarn)).toBe('1.2.3')
      const pnpm = fakeSources(() => Effect.succeed({ stdout: '{"example":{"latest":"1.2.0"}}', exitCode: 1 }))
      expect(yield* lookupWith({ _tag: 'pnpm', packageName: 'example' }, pnpm)).toBe('1.2.0')
      expect(pnpm.calls).toHaveLength(1)
    }),
  )

  it.effect('asks mise and Chocolatey for the version each one would install', () =>
    Effect.gen(function* () {
      const mise = fakeSources(respond({ '/usr/bin/mise latest claude': '2.1.0\n' }))
      expect(yield* lookupWith({ _tag: 'mise', mise: '/usr/bin/mise', tool: 'claude' }, mise)).toBe('2.1.0')
      const choco = fakeSources(respond({ 'choco search claude-code --exact --limit-output': 'claude-code|2.1.1\r\n' }))
      expect(yield* lookupWith({ _tag: 'chocolatey', packageName: 'claude-code' }, choco)).toBe('2.1.1')
    }),
  )

  it('parses each manager output', () => {
    const pkg = '@openai/codex'
    const newer = { _tag: 'newer', version: '1.2.0' }
    expect(parseOutdatedJson('{"@openai/codex":{"current":"1.0.0","latest":"1.2.0"}}', pkg)).toEqual(newer)
    expect(parseOutdatedJson('{"@openai/codex":[{"latest":"1.2.0"},{"latest":"1.2.0"}]}', pkg)).toEqual(newer)
    expect(parseOutdatedJson('{"@openai/codex":[]}', pkg)).toEqual({ _tag: 'unknown' })
    expect(parseOutdatedJson('{}', pkg)).toEqual({ _tag: 'current' })
    expect(parseOutdatedJson('', pkg)).toEqual({ _tag: 'unknown' })
    expect(parseOutdatedJson('{"error":{"code":"ENOTFOUND"}}', pkg)).toEqual({ _tag: 'unknown' })
    expect(parseOutdatedJson('npm WARN garbage', pkg)).toEqual({ _tag: 'unknown' })
    const table = ['| Package | Current | Update | Latest |', '| @openai/codex | 1.0.0 | 1.0.0 | 1.3.0 * |'].join('\n')
    expect(parseBunOutdated(table, pkg)).toEqual({ _tag: 'newer', version: '1.3.0' })
    expect(parseBunOutdated('', pkg)).toEqual({ _tag: 'unknown' })
    expect(parseBrewInfo('{"formulae":[{"versions":{"stable":"0.9.1"}}],"casks":[]}', 'formula')).toBe('0.9.1')
    expect(parseBrewInfo('{"formulae":[],"casks":[{"version":"2.0.1,abc"}]}', 'cask')).toBe('2.0.1')
    expect(parseBrewInfo('{"casks":[{"version":"latest"}]}', 'cask')).toBeNull()
    expect(parseYarnInfo('{"type":"inspect","data":"1.2.3"}\n')).toBe('1.2.3')
    expect([parseNpmView('"1.2.3"\n'), parseNpmView('["1.2.3"]'), parseNpmView('{"error":{}}')]).toEqual([
      '1.2.3',
      '1.2.3',
      null,
    ])
    expect(parseChocolateySearch('other|9.0.0\nClaude-Code|2.0.0\n', 'claude-code')).toBe('2.0.0')
    expect(parseChocolateySearch('', 'claude-code')).toBeNull()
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

describe('harness maintenance release channels', () => {
  const claude: LatestLookup = { _tag: 'release', url: 'https://releases.test/claude', format: 'version' }
  const codex: LatestLookup = { _tag: 'release', url: 'https://releases.test/codex', format: 'rust-tag' }
  const answering = (body: string, status = 200) =>
    fakeSources(respond({}), () => Effect.succeed(new Response(body, { status })))

  it.effect('reads one version with a request that carries no trace or identifying header', () =>
    Effect.gen(function* () {
      const text = answering('2.1.355\n')
      expect(yield* lookupWith(claude, text)).toBe('2.1.355')
      expect(text.requests).toEqual([{ url: 'https://releases.test/claude', headers: {} }])
      expect(text.calls).toEqual([])
      expect(yield* lookupWith(codex, answering('{"assets":[],"tag_name":"rust-v0.179.0"}'))).toBe('0.179.0')
    }),
  )

  it.effect('treats any other answer as unknown', () =>
    Effect.gen(function* () {
      for (const body of ['', '<html>2.1.355</html>', '2.1', '2.1.355-beta.1', 'v2.1.355'])
        expect(yield* lookupWith(claude, answering(body))).toBeNull()
      for (const body of ['', 'rust-v0.1.0', '{}', '{"tag_name":"v0.1.0"}', '{"tag_name":"rust-v0.1.0-alpha.1"}'])
        expect(yield* lookupWith(codex, answering(body))).toBeNull()
      expect(yield* lookupWith(claude, answering('2.1.355', 503))).toBeNull()
    }),
  )

  it.effect('gives up after 4 seconds', () =>
    Effect.gen(function* () {
      const stalled = fakeSources(respond({}), () => Effect.never)
      const fiber = yield* Effect.forkChild(lookupWith(claude, stalled), { startImmediately: true })
      yield* TestClock.adjust('4 seconds')
      expect(yield* Fiber.join(fiber)).toBeNull()
    }),
  )

  it('follows the last settings file that names a Claude channel', () => {
    const channel = (files: Record<string, string>, facts: Partial<MaintenanceHost> = {}) =>
      claudeUpdateChannel(
        fakeHost({
          readText: path => files[path] ?? null,
          listDir: () => ['20-b.json', '10-a.json', '.30-hidden.json', 'notes.txt'],
          ...facts,
        }),
      )
    const user = '/home/u/.claude/settings.json'
    const managed = '/etc/claude-code/managed-settings.json'
    const dropIn = (name: string) => `/etc/claude-code/managed-settings.d/${name}`
    const stable = '{"autoUpdatesChannel":"stable","model":"x"}'
    const latest = '{"autoUpdatesChannel":"latest"}'
    expect(channel({})).toBe('latest')
    expect(channel({ [user]: stable })).toBe('stable')
    expect(channel({ [user]: '{ broken' })).toBe('latest')
    expect(channel({ [user]: '{"autoUpdatesChannel":"nightly"}' })).toBe('latest')
    expect(channel({ [user]: latest, [managed]: stable })).toBe('stable')
    expect(channel({ [managed]: latest, [dropIn('10-a.json')]: latest, [dropIn('20-b.json')]: stable })).toBe('stable')
    expect(channel({ [user]: stable, [managed]: '{}', [dropIn('.30-hidden.json')]: latest })).toBe('stable')
    expect(channel({ '/work/claude/settings.json': stable }, { env: { CLAUDE_CONFIG_DIR: '/work/claude' } })).toBe(
      'stable',
    )
    expect(
      channel(
        { [String.raw`D:\Apps\ClaudeCode\managed-settings.json`]: stable },
        { platform: 'win32', env: { ProgramFiles: String.raw`D:\Apps` } },
      ),
    ).toBe('stable')
  })
})

describe('Homebrew metadata refresh', () => {
  it.effect('updates with a 60 second limit unless brew reports the opt-out', () =>
    Effect.gen(function* () {
      const refresh = (config: string | null) => {
        const sources = fakeSources(respond(config === null ? {} : { 'brew config': config }))
        return refreshHomebrew('brew', fakeHost()).pipe(
          Effect.provide(sources.layer),
          Effect.map(() => sources.calls.filter(call => call.args[0] === 'update')),
        )
      }
      expect(yield* refresh('HOMEBREW_VERSION: 5.0.0')).toMatchObject([
        { args: ['update', '--auto-update'], options: { timeoutMs: 60_000 } },
      ])
      expect(yield* refresh('HOMEBREW_NO_AUTO_UPDATE: set')).toEqual([])
      expect(yield* refresh(null)).toEqual([])
    }),
  )
})

describe('harness maintenance latest-version cache', () => {
  it.effect('does not repopulate an invalidated cache with a running lookup', () =>
    Effect.gen(function* () {
      const cache = yield* makeLatestVersionCache
      const pending = yield* Deferred.make<string>()
      const entered = yield* Deferred.make<undefined>()
      const lookup = Deferred.succeed(entered, undefined).pipe(Effect.andThen(Deferred.await(pending)))
      const fiber = yield* Effect.forkChild(cache.get('key', lookup))
      yield* Deferred.await(entered)
      yield* cache.invalidate
      yield* Deferred.succeed(pending, '1.0.0')
      expect(yield* Fiber.join(fiber)).toBe('1.0.0')
      expect(yield* cache.get('key', Effect.succeed('2.0.0'))).toBe('2.0.0')
    }),
  )

  it.effect('keeps found answers for an hour, missing ones for a minute, and bypasses on fresh', () =>
    Effect.gen(function* () {
      const counts = { found: 0, missing: 0 }
      const found = Effect.sync(() => {
        counts.found += 1
        return '1.0.0'
      })
      const missing = Effect.sync(() => {
        counts.missing += 1
        return null
      })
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
      yield* cache.invalidate
      yield* cache.get('found', found)
      expect(counts.found).toBe(4)
    }),
  )

  it.effect('keeps the last known version when a later lookup finds nothing', () =>
    Effect.gen(function* () {
      const cache = yield* makeLatestVersionCache
      yield* cache.get('key', Effect.succeed('1.1.0'))
      const missing = Effect.succeed(null)
      expect(yield* cache.get('key', missing, { fresh: true })).toBe('1.1.0')
      expect(yield* cache.get('key', Effect.succeed('9.9.9'))).toBe('1.1.0')
      yield* cache.invalidate
      expect(yield* cache.get('key', missing)).toBe('1.1.0')
      expect(yield* cache.get('other', missing)).toBeNull()
      yield* TestClock.adjust(Duration.minutes(2))
      expect(yield* cache.get('key', Effect.succeed('1.2.0'))).toBe('1.2.0')
    }),
  )

  it.effect('shares one running lookup, which outlives the caller that started it', () =>
    Effect.gen(function* () {
      const cache = yield* makeLatestVersionCache
      const pending = yield* Deferred.make<string>()
      const entered = yield* Deferred.make<undefined>()
      let lookups = 0
      const lookup = Effect.suspend(() => {
        lookups += 1
        return Deferred.succeed(entered, undefined).pipe(Effect.andThen(Deferred.await(pending)))
      })
      const first = yield* Effect.forkChild(cache.get('key', lookup))
      yield* Deferred.await(entered)
      const second = yield* Effect.forkChild(cache.get('key', lookup, { fresh: true }), { startImmediately: true })
      yield* Fiber.interrupt(first)
      yield* Deferred.succeed(pending, '1.0.0')
      expect(yield* Fiber.join(second)).toBe('1.0.0')
      expect(lookups).toBe(1)
    }),
  )
})
