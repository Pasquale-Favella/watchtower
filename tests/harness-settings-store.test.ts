import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import * as Effect from 'effect/Effect'
import * as Fiber from 'effect/Fiber'
import * as Layer from 'effect/Layer'
import * as Stream from 'effect/Stream'
import { afterEach, describe, expect, it } from 'vitest'

import { HarnessSettingsError, HarnessSettingsStore } from '../src/core/ports/harness-settings.js'
import { SecretCipher, SecretCipherError } from '../src/core/ports/secret-cipher.js'
import {
  harnessSettingsFilePersistence,
  type HarnessSettingsPersistence,
  harnessSettingsStoreLayer,
} from '../src/platform/electron/main/harness-settings-store.js'
import type { HarnessSettingsView } from '../src/shared/schemas/harness-settings.js'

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
        yield* store.apply({ _tag: 'set-enabled', kind: 'codex', enabled: false })
        const view = yield* store.apply({
          _tag: 'set-environment',
          kind: 'codex',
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
    expect(result.initial).toEqual({ automaticUpdateChecks: true, encryptionAvailable: true, harnesses: {} })
    expect(result.view.harnesses.codex).toEqual({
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
      version: 1,
      harnesses: {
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
          kind: 'claude',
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
          kind: 'claude',
          environment: [
            { name: 'TOKEN', sensitive: true, value: { redacted: true } },
            { name: 'EXTRA', sensitive: false, value: '1' },
          ],
        })
        const missing = yield* Effect.result(
          store.apply({
            _tag: 'set-environment',
            kind: 'claude',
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
            kind: 'gemini',
            environment: [{ name: 'K', sensitive: true, value: 'v' }],
          }),
        )
        const plain = yield* store.apply({
          _tag: 'set-environment',
          kind: 'gemini',
          environment: [{ name: 'K', sensitive: false, value: 'v' }],
        })
        return { sensitive, plain }
      }),
      { cipher: SecretCipher.unavailable },
    )
    expect(outcome.sensitive).toMatchObject({ _tag: 'Failure', failure: { code: 'encryption-unavailable' } })
    expect(outcome.plain.encryptionAvailable).toBe(false)
    expect(outcome.plain.harnesses.gemini?.environment).toEqual([{ name: 'K', sensitive: false, value: 'v' }])
  })

  it('clears fields with null or empty lists, resets a kind, and preserves unknown kinds on write', async () => {
    const file = settingsFile()
    writeFileSync(file, JSON.stringify({ harnesses: { 'future-harness': { x: 1 }, pi: { displayName: 'Pi' } } }))
    const view = await run(
      harnessSettingsFilePersistence(file),
      Effect.gen(function* () {
        const store = yield* HarnessSettingsStore
        yield* store.apply({ _tag: 'set-runtime', kind: 'codex', binaryPath: '/opt/codex', launchArgs: ['--x'] })
        yield* store.apply({ _tag: 'set-runtime', kind: 'codex', binaryPath: null, launchArgs: [] })
        yield* store.apply({ _tag: 'set-identity', kind: 'claude', displayName: 'Work Claude', accentColor: '#ff8800' })
        yield* store.apply({
          _tag: 'set-model-preferences',
          kind: 'claude',
          hidden: ['a'],
          favorites: ['b'],
          order: ['b', 'a'],
        })
        yield* store.apply({
          _tag: 'set-custom-models',
          kind: 'claude',
          customModels: [{ slug: 'my-model', name: 'Mine' }],
        })
        yield* store.apply({ _tag: 'reset', kind: 'pi' })
        return yield* store.apply({ _tag: 'set-automatic-update-checks', enabled: false })
      }),
    )
    expect(view).toEqual({
      automaticUpdateChecks: false,
      encryptionAvailable: true,
      harnesses: {
        claude: {
          displayName: 'Work Claude',
          accentColor: '#ff8800',
          hiddenModels: ['a'],
          favoriteModels: ['b'],
          modelOrder: ['b', 'a'],
          customModels: [{ slug: 'my-model', name: 'Mine' }],
        },
      },
    })
    expect(JSON.parse(readFileSync(file, 'utf8')).harnesses).toMatchObject({ 'future-harness': { x: 1 } })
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
        const failed = yield* Effect.result(store.apply({ _tag: 'set-enabled', kind: 'codex', enabled: false }))
        return { initial, failed, after: yield* store.get }
      }),
    )
    expect(outcome.initial).toEqual({ automaticUpdateChecks: true, harnesses: {} })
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
        yield* store.apply({ _tag: 'set-enabled', kind: 'codex', enabled: false })
        yield* store.apply({ _tag: 'set-enabled', kind: 'codex', enabled: true })
        return yield* Fiber.join(collected)
      }),
    )
    expect(views.map(view => view.harnesses.codex)).toEqual([{ enabled: false }, undefined])
  })
})
