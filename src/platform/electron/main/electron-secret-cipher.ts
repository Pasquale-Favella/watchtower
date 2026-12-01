import * as Effect from 'effect/Effect'
import * as Layer from 'effect/Layer'
import { safeStorage } from 'electron'

import { SecretCipher, SecretCipherError } from '@/core/ports/secret-cipher.js'

type SafeStorage = Pick<
  typeof safeStorage,
  'isEncryptionAvailable' | 'encryptString' | 'decryptString' | 'getSelectedStorageBackend'
>

function encryptionAvailable(storage: SafeStorage): boolean {
  if (!storage.isEncryptionAvailable()) return false
  // Linux without a keyring falls back to a hard-coded key; treat that as no encryption.
  return process.platform !== 'linux' || storage.getSelectedStorageBackend() !== 'basic_text'
}

/** Electron safeStorage (DPAPI / Keychain / libsecret). Usable only after `app.whenReady()`. */
export const electronSecretCipherLayer = (storage: SafeStorage = safeStorage): Layer.Layer<SecretCipher> =>
  Layer.succeed(
    SecretCipher,
    SecretCipher.of({
      isAvailable: Effect.sync(() => encryptionAvailable(storage)).pipe(Effect.orElseSucceed(() => false)),
      encrypt: plaintext =>
        Effect.try({
          try: () => {
            if (!encryptionAvailable(storage)) throw new Error('unavailable')
            return storage.encryptString(plaintext).toString('base64')
          },
          catch: () => new SecretCipherError({ code: 'encrypt-failed' }),
        }),
      decrypt: ciphertext =>
        Effect.try({
          try: () => storage.decryptString(Buffer.from(ciphertext, 'base64')),
          catch: () => new SecretCipherError({ code: 'decrypt-failed' }),
        }),
    }),
  )
