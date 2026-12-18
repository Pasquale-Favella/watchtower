import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import { HarnessSettingsError, HarnessSettingsStore } from '@watchtower/core/ports/harness-settings'
import { SecretCipher, SecretCipherError } from '@watchtower/core/ports/secret-cipher'
import type { HarnessSettingsView } from '@watchtower/shared/schemas/harness-settings'
import * as Effect from 'effect/Effect'
import * as Fiber from 'effect/Fiber'
import * as Layer from 'effect/Layer'
import * as Stream from 'effect/Stream'
import { afterEach, describe, expect, it } from 'vitest'

import {
  harnessSettingsFilePersistence,
  type HarnessSettingsPersistence,
  harnessSettingsStoreLayer,
} from '../src/platform/electron/main/harness-settings-store.js'

const directories: string[] = []
function settingsFile(): string {
  const directory = mkdtempSync(join(tmpdir(), 'watchtower-harness-settings-'))
  directories.push(directory)
  return join(directory, 'harness-settings.json')
}
afterEach(() => {
  for (const directory of directories.splice(0)) rmSync(directory, { recursive: true, force: true })
})

/** Reversible fake: "ENC:" + plaintext, base64. */
const fakeCipher = Layer.succeed(
  SecretCipher,
  SecretCipher.of({
    isAvailable: Effect.succeed(true),
    encrypt: plaintext => Effect.succeed(Buffer.from(`ENC:${plaintext}`, 'utf8').toString('base64')),
    decrypt: ciphertext => {
      const text = Buffer.from(ciphertext, 'base64').toString('utf8')
      return text.startsWith('ENC:')
        ? Effect.succeed(text.slice(4))
        : Effect.fail(new SecretCipherError({ code: 'decrypt-failed' }))
    },
  }),
)

function run<A, E>(
  persistence: HarnessSettingsPersistence,
  program: Effect.Effect<A, E, HarnessSettingsStore>,
  options: { cipher?: Layer.Layer<SecretCipher>; onChange?: (view: HarnessSettingsView) => void } = {},
) {
  const layer = harnessSettingsStoreLayer({
    persistence,
    ...(options.onChange ? { onChange: options.onChange } : {}),
  }).pipe(Layer.provide(options.cipher ?? fakeCipher))
  return Effect.runPromise(program.pipe(Effect.provide(layer)))
}

describe('harness settings store', () => {
  it('starts from defaults without a file and persists changes atomically with sensitive values encrypted', async () => {
    const file = settingsFile()
    const published: HarnessSettingsView[] = []
    const result = await run(
      harnessSettingsFilePersistence(file),
      Effect.gen(function* () {
        const store = yield* HarnessSettingsStore
        const initial = yield* store.view
        yield* store.apply({ _tag: 'set-enabled', instanceId: 'codex', enabled: false })
        const view = yield* store.apply({
          _tag: 'set-environment',
          instanceId: 'codex',
          environment: [
            { name: 'HTTPS_PROXY', sensitive: false, value: 'http://proxy' },
            { name: 'OPENAI_API_KEY', sensitive: true, value: 'sk-very-secret' },
          ],
        })
        const environment = yield* store.resolvedEnvironment('codex')
        return { initial, view, environment }
      }),
      { onChange: view => published.push(view) },
    )
    expect(result.initial).toEqual({ automaticUpdateChecks: true, encryptionAvailable: true, instances: {} })
    expect(result.view.instances['codex']).toEqual({
      driver: 'codex',
      enabled: false,
      environment: [
        { name: 'HTTPS_PROXY', sensitive: false, value: 'http://proxy' },
        { name: 'OPENAI_API_KEY', sensitive: true, value: { redacted: true } },
      ],
    })
    expect(result.environment).toEqual({ HTTPS_PROXY: 'http://proxy', OPENAI_API_KEY: 'sk-very-secret' })
    const raw = readFileSync(file, 'utf8')
    expect(raw).not.toContain('sk-very-secret')
    expect(JSON.parse(raw)).toMatchObject({
      version: 2,
      instances: {
        codex: {
          environment: [{}, { name: 'OPENAI_API_KEY', sensitive: true, value: { encrypted: expect.any(String) } }],
        },
      },
    })
    expect(published).toHaveLength(2)
    expect(JSON.stringify(published)).not.toContain('sk-very-secret')
  })

  it('keeps a stored secret sent back redacted, and refuses a redacted value with no stored secret', async () => {
    const file = settingsFile()
    const persistence = harnessSettingsFilePersistence(file)
    await run(
      persistence,
      Effect.flatMap(HarnessSettingsStore, store =>
        store.apply({
          _tag: 'set-environment',
          instanceId: 'claude',
          environment: [{ name: 'TOKEN', sensitive: true, value: 'first' }],
        }),
      ),
    )
    const outcome = await run(
      persistence,
      Effect.gen(function* () {
        const store = yield* HarnessSettingsStore
        yield* store.apply({
          _tag: 'set-environment',
          instanceId: 'claude',
          environment: [
            { name: 'TOKEN', sensitive: true, value: { redacted: true } },
            { name: 'EXTRA', sensitive: false, value: '1' },
          ],
        })
        const missing = yield* Effect.result(
          store.apply({
            _tag: 'set-environment',
            instanceId: 'claude',
            environment: [{ name: 'OTHER', sensitive: true, value: { redacted: true } }],
          }),
        )
        return { environment: yield* store.resolvedEnvironment('claude'), missing }
      }),
    )
    expect(outcome.environment).toEqual({ TOKEN: 'first', EXTRA: '1' })
    expect(outcome.missing).toMatchObject({
      _tag: 'Failure',
      failure: { _tag: 'HarnessSettingsError', code: 'missing-secret' },
    })
  })

  it('rejects sensitive variables when encryption is unavailable but accepts plain ones', async () => {
    const outcome = await run(
      harnessSettingsFilePersistence(settingsFile()),
      Effect.gen(function* () {
        const store = yield* HarnessSettingsStore
        const sensitive = yield* Effect.result(
          store.apply({
            _tag: 'set-environment',
            instanceId: 'gemini',
            environment: [{ name: 'K', sensitive: true, value: 'v' }],
          }),
        )
        const plain = yield* store.apply({
          _tag: 'set-environment',
          instanceId: 'gemini',
          environment: [{ name: 'K', sensitive: false, value: 'v' }],
        })
        return { sensitive, plain }
      }),
      { cipher: SecretCipher.unavailable },
    )
    expect(outcome.sensitive).toMatchObject({ _tag: 'Failure', failure: { code: 'encryption-unavailable' } })
    expect(outcome.plain.encryptionAvailable).toBe(false)
    expect(outcome.plain.instances['gemini']?.environment).toEqual([{ name: 'K', sensitive: false, value: 'v' }])
  })

  it('clears fields with null or empty lists, resets a default instance, and preserves unknown kinds on write', async () => {
    const file = settingsFile()
    writeFileSync(file, JSON.stringify({ harnesses: { 'future-harness': { x: 1 }, pi: { displayName: 'Pi' } } }))
    const view = await run(
      harnessSettingsFilePersistence(file),
      Effect.gen(function* () {
        const store = yield* HarnessSettingsStore
        yield* store.apply({ _tag: 'set-runtime', instanceId: 'codex', binaryPath: '/opt/codex', launchArgs: ['--x'] })
        yield* store.apply({ _tag: 'set-runtime', instanceId: 'codex', binaryPath: null, launchArgs: [] })
        yield* store.apply({
          _tag: 'set-identity',
          instanceId: 'claude',
          displayName: 'Work Claude',
          accentColor: '#ff8800',
        })
        yield* store.apply({
          _tag: 'set-model-preferences',
          instanceId: 'claude',
          hidden: ['a'],
          favorites: ['b'],
          order: ['b', 'a'],
        })
        yield* store.apply({
          _tag: 'set-custom-models',
          instanceId: 'claude',
          customModels: [{ slug: 'my-model', name: 'Mine' }],
        })
        yield* store.apply({ _tag: 'remove', instanceId: 'pi' })
        return yield* store.apply({ _tag: 'set-automatic-update-checks', enabled: false })
      }),
    )
    expect(view).toEqual({
      automaticUpdateChecks: false,
      encryptionAvailable: true,
      instances: {
        claude: {
          driver: 'claude',
          displayName: 'Work Claude',
          accentColor: '#ff8800',
          config: {
            hiddenModels: ['a'],
            favoriteModels: ['b'],
            modelOrder: ['b', 'a'],
            customModels: [{ slug: 'my-model', name: 'Mine' }],
          },
        },
      },
    })
    // The version 1 entry of an unknown kind is kept, lifted into the instance shape.
    expect(JSON.parse(readFileSync(file, 'utf8'))).toMatchObject({
      version: 2,
      instances: { 'future-harness': { driver: 'future-harness', config: { x: 1 } } },
    })
  })

  it('falls back to defaults on a corrupt file and leaves state unchanged when a write fails', async () => {
    let contents: string | undefined = '{broken'
    let failWrites = false
    const persistence: HarnessSettingsPersistence = {
      read: Effect.sync(() => contents),
      write: json =>
        failWrites
          ? Effect.fail(new HarnessSettingsError({ code: 'persist-failed' }))
          : Effect.sync(() => {
              contents = json
            }),
    }
    const outcome = await run(
      persistence,
      Effect.gen(function* () {
        const store = yield* HarnessSettingsStore
        const initial = yield* store.get
        failWrites = true
        const failed = yield* Effect.result(store.apply({ _tag: 'set-enabled', instanceId: 'codex', enabled: false }))
        return { initial, failed, after: yield* store.get }
      }),
    )
    expect(outcome.initial).toEqual({ automaticUpdateChecks: true, instances: {} })
    expect(outcome.failed).toMatchObject({ _tag: 'Failure', failure: { code: 'persist-failed' } })
    expect(outcome.after).toEqual(outcome.initial)
    expect(contents).toBe('{broken')
  })

  it('streams each applied change to subscribers', async () => {
    const views = await run(
      harnessSettingsFilePersistence(settingsFile()),
      Effect.gen(function* () {
        const store = yield* HarnessSettingsStore
        const collected = yield* Effect.forkChild(Stream.runCollect(store.changes.pipe(Stream.take(2))), {
          startImmediately: true,
        })
        yield* Effect.yieldNow
        yield* store.apply({ _tag: 'set-enabled', instanceId: 'codex', enabled: false })
        yield* store.apply({ _tag: 'set-enabled', instanceId: 'codex', enabled: true })
        return yield* Fiber.join(collected)
      }),
    )
    expect(views.map(view => view.instances['codex'])).toEqual([{ driver: 'codex', enabled: false }, undefined])
  })
})

describe('harness instances in the store', () => {
  it('creates extra instances, refuses a duplicate id, and deletes an extra instance on remove', async () => {
    const file = settingsFile()
    const outcome = await run(
      harnessSettingsFilePersistence(file),
      Effect.gen(function* () {
        const store = yield* HarnessSettingsStore
        yield* store.apply({
          _tag: 'create',
          instanceId: 'codex_work',
          instance: { driver: 'codex', displayName: 'Work', config: { homePath: '~/.codex-work', agentId: 'x' } },
        })
        const duplicate = yield* Effect.result(
          store.apply({ _tag: 'create', instanceId: 'codex_work', instance: { driver: 'codex' } }),
        )
        const defaultTaken = yield* Effect.result(
          store.apply({ _tag: 'create', instanceId: 'claude', instance: { driver: 'claude' } }),
        )
        const wrongDriver = yield* Effect.result(
          store.apply({ _tag: 'upsert', instanceId: 'claude', instance: { driver: 'codex' } }),
        )
        const created = yield* store.view
        const listed = (yield* store.instances).map(entry => entry.instanceId)
        yield* store.apply({ _tag: 'remove', instanceId: 'codex_work' })
        const unknown = yield* Effect.result(store.apply({ _tag: 'remove', instanceId: 'codex_work' }))
        return { duplicate, defaultTaken, wrongDriver, created, listed, after: yield* store.view, unknown }
      }),
    )
    // Config keys another driver owns are dropped.
    expect(outcome.created.instances['codex_work']).toEqual({
      driver: 'codex',
      displayName: 'Work',
      config: { homePath: '~/.codex-work' },
    })
    expect(outcome.duplicate).toMatchObject({ _tag: 'Failure', failure: { code: 'duplicate-instance' } })
    expect(outcome.defaultTaken).toMatchObject({ _tag: 'Failure', failure: { code: 'duplicate-instance' } })
    expect(outcome.wrongDriver).toMatchObject({ _tag: 'Failure', failure: { code: 'invalid-settings' } })
    expect(outcome.listed).toContain('codex')
    expect(outcome.listed).toContain('codex_work')
    expect(outcome.after.instances).toEqual({})
    expect(outcome.unknown).toMatchObject({ _tag: 'Failure', failure: { code: 'unknown-instance' } })
  })

  it('removes an entry kept only because this build cannot decode it, and keeps the others', async () => {
    const file = settingsFile()
    writeFileSync(
      file,
      JSON.stringify({
        version: 2,
        instances: {
          future_one: { driver: 'future-driver', config: { x: 1 } },
          future_two: { driver: 'future-driver' },
        },
      }),
    )
    const outcome = await run(
      harnessSettingsFilePersistence(file),
      Effect.gen(function* () {
        const store = yield* HarnessSettingsStore
        yield* store.apply({ _tag: 'remove', instanceId: 'future_one' })
        const again = yield* Effect.result(store.apply({ _tag: 'remove', instanceId: 'future_one' }))
        // The id is free again once removed.
        yield* store.apply({ _tag: 'create', instanceId: 'future_one', instance: { driver: 'codex' } })
        return { again }
      }),
    )
    expect(outcome.again).toMatchObject({ _tag: 'Failure', failure: { code: 'unknown-instance' } })
    const written = JSON.parse(readFileSync(file, 'utf8')) as { instances: Record<string, unknown> }
    expect(written.instances).toEqual({ future_two: { driver: 'future-driver' }, future_one: { driver: 'codex' } })
  })

  it('reports each applied removal with the instance as it was', async () => {
    const removals = await run(
      harnessSettingsFilePersistence(settingsFile()),
      Effect.gen(function* () {
        const store = yield* HarnessSettingsStore
        const fiber = yield* store.removals!.pipe(Stream.take(2), Stream.runCollect, Effect.forkChild)
        yield* Effect.yieldNow
        yield* store.apply({ _tag: 'create', instanceId: 'agy_work', instance: { driver: 'antigravity' } })
        yield* store.apply({ _tag: 'remove', instanceId: 'agy_work' })
        yield* store.apply({ _tag: 'remove', instanceId: 'antigravity' })
        return yield* Fiber.join(fiber)
      }),
    )
    expect([...removals]).toEqual([
      { instanceId: 'agy_work', instance: { driver: 'antigravity' } },
      { instanceId: 'antigravity', instance: { driver: 'antigravity' } },
    ])
  })

  it('resets a default instance on remove and synthesizes it again', async () => {
    const outcome = await run(
      harnessSettingsFilePersistence(settingsFile()),
      Effect.gen(function* () {
        const store = yield* HarnessSettingsStore
        yield* store.apply({ _tag: 'set-identity', instanceId: 'pi', displayName: 'My Pi', accentColor: null })
        const edited = (yield* store.instances).find(entry => entry.instanceId === 'pi')
        yield* store.apply({ _tag: 'remove', instanceId: 'pi' })
        const reset = (yield* store.instances).find(entry => entry.instanceId === 'pi')
        return { edited, reset, view: yield* store.view }
      }),
    )
    expect(outcome.edited).toMatchObject({ stored: true, isDefault: true, instance: { displayName: 'My Pi' } })
    expect(outcome.reset).toEqual({
      instanceId: 'pi',
      driver: 'pi',
      isDefault: true,
      stored: false,
      enabled: true,
      instance: { driver: 'pi' },
    })
    expect(outcome.view.instances).toEqual({})
  })

  it('keeps Antigravity disabled until enabled and stores only a state that differs from the default', async () => {
    const outcome = await run(
      harnessSettingsFilePersistence(settingsFile()),
      Effect.gen(function* () {
        const store = yield* HarnessSettingsStore
        const before = (yield* store.instances).find(entry => entry.instanceId === 'antigravity')?.enabled
        const enabled = yield* store.apply({ _tag: 'set-enabled', instanceId: 'antigravity', enabled: true })
        const disabled = yield* store.apply({ _tag: 'set-enabled', instanceId: 'antigravity', enabled: false })
        return { before, enabled, disabled }
      }),
    )
    expect(outcome.before).toBe(false)
    expect(outcome.enabled.instances['antigravity']).toEqual({ driver: 'antigravity', enabled: true })
    expect(outcome.disabled.instances['antigravity']).toBeUndefined()
  })

  it('encrypts a secret config field, redacts it on reads and decrypts it only for spawn', async () => {
    const file = settingsFile()
    const persistence = harnessSettingsFilePersistence(file)
    const published: HarnessSettingsView[] = []
    const first = await run(
      persistence,
      Effect.gen(function* () {
        const store = yield* HarnessSettingsStore
        const view = yield* store.apply({
          _tag: 'create',
          instanceId: 'antigravity_key',
          instance: {
            driver: 'antigravity',
            enabled: true,
            config: { authMethod: 'gemini-api-key', apiKey: 'AIza-very-secret' },
          },
        })
        return { view, secrets: yield* store.resolvedSecretConfig('antigravity_key') }
      }),
      { onChange: view => published.push(view) },
    )
    expect(first.view.instances['antigravity_key']?.config).toEqual({
      authMethod: 'gemini-api-key',
      apiKey: { redacted: true },
    })
    expect(first.secrets).toEqual({ apiKey: 'AIza-very-secret' })
    expect(readFileSync(file, 'utf8')).not.toContain('AIza-very-secret')
    expect(JSON.stringify(published)).not.toContain('AIza-very-secret')

    const second = await run(
      persistence,
      Effect.gen(function* () {
        const store = yield* HarnessSettingsStore
        // The marker keeps the stored key; changing other fields does not touch it.
        yield* store.apply({
          _tag: 'upsert',
          instanceId: 'antigravity_key',
          instance: {
            driver: 'antigravity',
            enabled: true,
            config: { authMethod: 'gemini-api-key', apiKey: { redacted: true }, gcpLocation: 'europe-west1' },
          },
        })
        const kept = yield* store.resolvedSecretConfig('antigravity_key')
        const missing = yield* Effect.result(
          store.apply({
            _tag: 'create',
            instanceId: 'antigravity_other',
            instance: { driver: 'antigravity', config: { apiKey: { redacted: true } } },
          }),
        )
        return { kept, missing }
      }),
    )
    expect(second.kept).toEqual({ apiKey: 'AIza-very-secret' })
    expect(second.missing).toMatchObject({ _tag: 'Failure', failure: { code: 'missing-secret' } })
  })

  it('migrates a version 1 file and writes version 2 on the next save', async () => {
    const file = settingsFile()
    writeFileSync(
      file,
      JSON.stringify({
        version: 1,
        automaticUpdateChecks: false,
        harnesses: { codex: { enabled: false, binaryPath: '/opt/codex', favoriteModels: ['gpt-5'] } },
      }),
    )
    const before = readFileSync(file, 'utf8')
    const outcome = await run(
      harnessSettingsFilePersistence(file),
      Effect.gen(function* () {
        const store = yield* HarnessSettingsStore
        const loaded = yield* store.view
        const untouched = readFileSync(file, 'utf8')
        yield* store.apply({ _tag: 'set-identity', instanceId: 'claude', displayName: 'Claude', accentColor: null })
        return { loaded, untouched }
      }),
    )
    expect(outcome.untouched).toBe(before)
    expect(outcome.loaded).toEqual({
      automaticUpdateChecks: false,
      encryptionAvailable: true,
      instances: {
        codex: { driver: 'codex', enabled: false, config: { binaryPath: '/opt/codex', favoriteModels: ['gpt-5'] } },
      },
    })
    expect(JSON.parse(readFileSync(file, 'utf8'))).toEqual({
      version: 2,
      automaticUpdateChecks: false,
      instances: {
        codex: { driver: 'codex', enabled: false, config: { binaryPath: '/opt/codex', favoriteModels: ['gpt-5'] } },
        claude: { driver: 'claude', displayName: 'Claude' },
      },
    })
  })
})
