import { SecretCipher } from '@watchtower/core/ports/secret-cipher'
import { Effect } from 'effect'
import { describe, expect, it } from 'vitest'

import { electronSecretCipherLayer } from '../src/platform/electron/main/electron-secret-cipher.js'

function storage(options: { available?: boolean; backend?: string } = {}) {
  const calls: string[] = []
  return {
    calls,
    storage: {
      isEncryptionAvailable: () => {
        calls.push('isEncryptionAvailable')
        return options.available ?? true
      },
      encryptString: (plaintext: string) => {
        calls.push('encryptString')
        return Buffer.from(`sealed:${plaintext}`)
      },
      decryptString: (sealed: Buffer) => {
        calls.push('decryptString')
        return sealed.toString().replace(/^sealed:/, '')
      },
      getSelectedStorageBackend: () => (options.backend ?? 'gnome_libsecret') as never,
    },
  }
}

const run = <A>(
  layer: ReturnType<typeof electronSecretCipherLayer>,
  use: (cipher: Parameters<typeof SecretCipher.of>[0]) => Effect.Effect<A, unknown>,
) =>
  Effect.runPromise(
    Effect.gen(function* () {
      return yield* use(yield* SecretCipher)
    }).pipe(Effect.provide(layer)),
  )

describe('electron secret cipher', () => {
  it('reports macOS encryption as available without touching the Keychain', async () => {
    const fake = storage()
    const available = await run(electronSecretCipherLayer(fake.storage, 'darwin'), cipher => cipher.isAvailable)

    expect(available).toBe(true)
    expect(fake.calls).toEqual([])
  })

  it('reaches the Keychain on macOS only when a secret is sealed or opened', async () => {
    const fake = storage()
    const layer = electronSecretCipherLayer(fake.storage, 'darwin')
    const sealed = await run(layer, cipher => cipher.encrypt('token'))
    const opened = await run(layer, cipher => cipher.decrypt(sealed))

    expect(opened).toBe('token')
    expect(fake.calls).toEqual(['encryptString', 'decryptString'])
  })

  it('asks safeStorage on Windows and Linux, and treats the Linux basic_text fallback as unavailable', async () => {
    const windows = storage({ available: false })
    const linux = storage({ backend: 'basic_text' })

    expect(await run(electronSecretCipherLayer(windows.storage, 'win32'), cipher => cipher.isAvailable)).toBe(false)
    expect(await run(electronSecretCipherLayer(linux.storage, 'linux'), cipher => cipher.isAvailable)).toBe(false)
    expect(windows.calls).toEqual(['isEncryptionAvailable'])
    expect(linux.calls).toEqual(['isEncryptionAvailable'])
  })
})
