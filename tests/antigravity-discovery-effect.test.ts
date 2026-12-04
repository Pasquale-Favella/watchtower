import { mkdtempSync, rmSync } from 'node:fs'
import { mkdir, readdir, stat, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import { Deferred, Effect, Fiber, type FileSystem } from 'effect'
import { afterEach, beforeEach, vi } from 'vitest'

import { withProviderFileSystem } from './fixtures/provider-effects.js'
import { describe, expect, it } from './support/effect.js'

const homes = vi.hoisted(() => ({ home: '' }))

vi.mock('os', async importOriginal => {
  const actual = await importOriginal<typeof import('os')>()
  return { ...actual, homedir: () => homes.home }
})

vi.mock('fs/promises', async importOriginal => {
  const actual = await importOriginal<typeof import('fs/promises')>()
  return { ...actual, stat: vi.fn(actual.stat), readdir: vi.fn(actual.readdir) }
})

import { appPaths, Env, initAppPaths } from '../src/infrastructure/config/environment.js'
import {
  antigravity,
  discoverAntigravitySessionsEffect,
  getAntigravityStatusLineEventsPath,
} from '../src/infrastructure/provider-adapters/antigravity.js'
import type { Provider } from '../src/infrastructure/provider-adapters/types.js'

let root = ''
let priorCacheDir = ''

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), 'watchtower-antigravity-discovery-effect-'))
  homes.home = join(root, 'home')
  priorCacheDir = appPaths().cacheDir
  initAppPaths({ cacheDir: join(root, 'cache') })
})

afterEach(() => {
  initAppPaths({ cacheDir: priorCacheDir })
  vi.restoreAllMocks()
  rmSync(root, { recursive: true, force: true })
})

function nativeDiscovery(
  provider: Provider<FileSystem.FileSystem>,
): Provider<FileSystem.FileSystem>['discoverSessionsEffect'] {
  if (!provider.discoverSessionsEffect) throw new Error('Antigravity Effect discovery is unavailable')
  return provider.discoverSessionsEffect
}

describe('Antigravity Effect discovery', () => {
  it.effect('sorts file names within each root and filters extensions and non-files', () =>
    Effect.gen(function* () {
      const first = join(root, 'first')
      const second = join(root, 'second')
      yield* Effect.promise(async () => {
        await mkdir(first)
        await mkdir(second)
        await writeFile(join(first, 'z.pb'), '')
        await writeFile(join(first, 'A.DB'), '')
        await mkdir(join(first, 'folder.pb'))
        await writeFile(join(first, 'ignore.json'), '')
        await writeFile(join(second, 'b.pb'), '')
      })
      const sources = yield* discoverAntigravitySessionsEffect([
        { dir: first, project: 'first-project', extensions: ['.pb', '.db'] },
        { dir: second, project: 'second-project', extensions: ['.pb'] },
      ])

      expect(sources).toEqual([
        { path: join(first, 'A.DB'), project: 'first-project', provider: 'antigravity' },
        { path: join(first, 'z.pb'), project: 'first-project', provider: 'antigravity' },
        { path: join(second, 'b.pb'), project: 'second-project', provider: 'antigravity' },
      ])
    }),
  )

  it.effect('adds the statusline file last for default roots only', () =>
    Effect.gen(function* () {
      const home = homes.home
      const conversationDir = join(home, '.gemini', 'antigravity', 'conversations')
      yield* Effect.promise(async () => {
        await mkdir(conversationDir, { recursive: true })
        await mkdir(join(root, 'cache'), { recursive: true })
        await writeFile(join(conversationDir, 'conversation.pb'), '')
        await writeFile(getAntigravityStatusLineEventsPath(), '')
      })

      const nativeSources = yield* withProviderFileSystem(
        nativeDiscovery(antigravity)().pipe(Effect.provide(Env.layer)),
      )
      expect(nativeSources.map(source => source.path)).toEqual([
        join(conversationDir, 'conversation.pb'),
        getAntigravityStatusLineEventsPath(),
      ])
      expect(nativeSources.at(-1)).toEqual({
        path: getAntigravityStatusLineEventsPath(),
        project: 'antigravity-cli',
        provider: 'antigravity',
      })

      const explicitSources = yield* discoverAntigravitySessionsEffect([
        { dir: conversationDir, project: 'antigravity', extensions: ['.pb'] },
      ])
      expect(explicitSources.map(source => source.path)).toEqual([join(conversationDir, 'conversation.pb')])
    }),
  )

  it.effect('skips missing roots and per-file stat failures', () =>
    Effect.gen(function* () {
      const directory = join(root, 'root')
      yield* Effect.promise(async () => {
        await mkdir(directory)
        await writeFile(join(directory, 'bad.pb'), '')
        await writeFile(join(directory, 'good.pb'), '')
      })
      vi.mocked(stat).mockImplementation(async path => {
        if (String(path).endsWith('bad.pb')) throw new Error('stat failed')
        return await vi.importActual<typeof import('fs/promises')>('fs/promises').then(fs => fs.stat(path))
      })

      const sources = yield* discoverAntigravitySessionsEffect([
        { dir: join(root, 'missing'), project: 'missing', extensions: ['.pb'] },
        { dir: directory, project: 'present', extensions: ['.pb'] },
      ])
      expect(sources).toEqual([{ path: join(directory, 'good.pb'), project: 'present', provider: 'antigravity' }])
    }),
  )

  it.effect('fails immediately when the scan signal is already aborted', () =>
    Effect.gen(function* () {
      const controller = new AbortController()
      controller.abort(new Error('stop scan'))
      const error = yield* withProviderFileSystem(
        nativeDiscovery(antigravity)({ signal: controller.signal }).pipe(Effect.provide(Env.layer)),
      ).pipe(Effect.flip)
      expect(error).toHaveProperty('name', 'ScanAbortedError')
      expect(readdir).not.toHaveBeenCalled()
    }),
  )

  it.effect('waits for pending stat work to settle before aborting discovery', () =>
    Effect.gen(function* () {
      const directory = join(root, 'root')
      const file = join(directory, 'conversation.pb')
      const defaultRoot = join(homes.home, '.gemini', 'antigravity', 'conversations')
      yield* Effect.promise(async () => {
        await mkdir(directory)
        await writeFile(file, '')
        await mkdir(defaultRoot, { recursive: true })
        await writeFile(join(defaultRoot, 'conversation.pb'), '')
      })
      const started = yield* Deferred.make()
      const release = Promise.withResolvers<undefined>()
      vi.mocked(stat).mockImplementationOnce(async () => {
        Deferred.doneUnsafe(started, Effect.void)
        await release.promise
        return await vi.importActual<typeof import('fs/promises')>('fs/promises').then(fs => fs.stat(file))
      })
      const controller = new AbortController()
      const discovery = yield* withProviderFileSystem(
        nativeDiscovery(antigravity)({ signal: controller.signal }).pipe(Effect.provide(Env.layer)),
      ).pipe(Effect.forkChild)
      yield* Deferred.await(started)
      controller.abort(new Error('stop scan'))
      // One scheduler turn runs every fiber the abort resumed: discovery is still parked on the stat.
      yield* Effect.yieldNow
      expect(discovery.pollUnsafe()).toBeUndefined()
      release.resolve(undefined)
      const error = yield* Fiber.join(discovery).pipe(Effect.flip)
      expect(error).toHaveProperty('name', 'ScanAbortedError')
    }),
  )
})
