import * as Context from 'effect/Context'
import * as Effect from 'effect/Effect'
import * as Layer from 'effect/Layer'
import * as Schema from 'effect/Schema'

export class SecretCipherError extends Schema.TaggedError<SecretCipherError>()('SecretCipherError', {
  code: Schema.Literals(['unavailable', 'encrypt-failed', 'decrypt-failed']),
}) {}

/** Ciphertext is base64. */
export class SecretCipher extends Context.Service<
  SecretCipher,
  {
    /** False when the OS offers no real encryption, including Linux `basic_text`. */
    readonly isAvailable: Effect.Effect<boolean>
    readonly encrypt: (plaintext: string) => Effect.Effect<string, SecretCipherError>
    readonly decrypt: (ciphertext: string) => Effect.Effect<string, SecretCipherError>
  }
>()('watchtower/core/SecretCipher') {
  /** Rejects sensitive values instead of storing them unencrypted. */
  static readonly unavailable: Layer.Layer<SecretCipher> = Layer.succeed(
    SecretCipher,
    SecretCipher.of({
      isAvailable: Effect.succeed(false),
      encrypt: () => Effect.fail(new SecretCipherError({ code: 'unavailable' })),
      decrypt: () => Effect.fail(new SecretCipherError({ code: 'unavailable' })),
    }),
  )
}
