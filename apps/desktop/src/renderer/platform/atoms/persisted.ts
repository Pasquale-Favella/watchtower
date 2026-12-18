import * as Atom from 'effect/reactivity/Atom'
import * as Schema from 'effect/Schema'

export type PersistedStorage = Pick<Storage, 'getItem' | 'setItem'>

function windowStorage(): PersistedStorage | null {
  try {
    return typeof window === 'undefined' ? null : window.localStorage
  } catch {
    // A sandboxed or headless window has no storage; preferences then last for the window.
    return null
  }
}

/** The storage persisted atoms read and write in this registry: the window's localStorage, or a seeded fake in tests. */
export const persistedStorageAtom: Atom.Atom<PersistedStorage | null> = Atom.keepAlive(Atom.readable(windowStorage))

/** Decodes a stored JSON value with `schema`; a missing, malformed or invalid value reads as `initial`. */
export function readPersisted<A, I>(
  storage: Pick<Storage, 'getItem'> | null,
  key: string,
  schema: Schema.Codec<A, I>,
  initial: A,
): A {
  try {
    const raw = storage?.getItem(key) ?? null
    if (raw === null) return initial
    const decoded = Schema.decodeUnknownOption(schema)(JSON.parse(raw))
    return decoded._tag === 'Some' ? decoded.value : initial
  } catch {
    return initial
  }
}

/** Encodes `value` with `schema` and stores it as JSON; a full or unavailable storage keeps the value in memory only. */
export function writePersisted<A, I>(
  storage: Pick<Storage, 'setItem'> | null,
  key: string,
  schema: Schema.Codec<A, I>,
  value: A,
): void {
  try {
    const encoded = Schema.encodeUnknownOption(schema)(value)
    if (encoded._tag === 'Some') storage?.setItem(key, JSON.stringify(encoded.value))
  } catch {
    // The value still applies in this window when storage is unavailable.
  }
}

/**
 * A window-wide preference kept in storage under `key`. The first read decodes the stored value with `schema`
 * (falling back to `initial`); every write goes through the atom, which keeps the value and stores it in the same step.
 * Nothing hydrates it from an effect, so its first render already shows the saved value.
 */
export function persistedAtom<A, I>(key: string, schema: Schema.Codec<A, I>, initial: A): Atom.Writable<A> {
  return Atom.keepAlive(
    Atom.writable(
      get => readPersisted(get(persistedStorageAtom), key, schema, initial),
      (context, value: A) => {
        context.setSelf(value)
        writePersisted(context.get(persistedStorageAtom), key, schema, value)
      },
    ),
  )
}
