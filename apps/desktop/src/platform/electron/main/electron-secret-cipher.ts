import { SecretCipher, SecretCipherError } from '@watchtower/core/ports/secret-cipher'
import * as Effect from 'effect/Effect'
import * as Layer from 'effect/Layer'
import { safeStorage } from 'electron'

type SafeStorage = Pick<
  typeof safeStorage,
  'isEncryptionAvailable' | 'encryptString' | 'decryptString' | 'getSelectedStorageBackend'
>

function encryptionAvailable(storage: SafeStorage, platform: NodeJS.Platform): boolean {
  // macOS always has the Keychain, and asking safeStorage creates its Safe Storage item there, which can block the main
  // thread on a Keychain authorization prompt. Only sealing or opening a secret the user saved may reach the Keychain.
  if (platform === 'darwin') return true
  if (!storage.isEncryptionAvailable()) return false
  // Linux without a keyring falls back to a hard-coded key; treat that as no encryption.
  return platform !== 'linux' || storage.getSelectedStorageBackend() !== 'basic_text'
}

/** Electron safeStorage (DPAPI / Keychain / libsecret). Usable only after `app.whenReady()`. */
export const electronSecretCipherLayer = (
  storage: SafeStorage = safeStorage,
  platform: NodeJS.Platform = process.platform,
): Layer.Layer<SecretCipher> =>
  Layer.succeed(
    SecretCipher,
    SecretCipher.of({
      isAvailable: Effect.sync(() => encryptionAvailable(storage, platform)).pipe(Effect.orElseSucceed(() => false)),
      encrypt: plaintext =>
        Effect.try({
          try: () => {
            if (!encryptionAvailable(storage, platform)) throw new Error('unavailable')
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
