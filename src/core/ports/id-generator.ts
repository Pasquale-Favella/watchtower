import * as Context from 'effect/Context'
import type * as Effect from 'effect/Effect'

/**
 * Identifiers for commands, reservations and folder names. Random values come from a cryptographic source in
 * production; a derived key is a pure function of its seed, so a retried command derives the same key.
 */
export class IdGenerator extends Context.Service<
  IdGenerator,
  {
    /** A random RFC 4122 version 4 UUID. */
    readonly randomUuid: Effect.Effect<string>
    /** `bytes` random bytes as lowercase hex (two characters per byte). */
    readonly randomHex: (bytes: number) => Effect.Effect<string>
    /** A stable 24-character lowercase hex key for `seed`: the first 96 bits of its SHA-256 digest. Keys are
     *  persisted in command ids, so the derivation must not change. */
    readonly derivedKey: (seed: string) => Effect.Effect<string>
  }
>()('watchtower/core/IdGenerator') {}
