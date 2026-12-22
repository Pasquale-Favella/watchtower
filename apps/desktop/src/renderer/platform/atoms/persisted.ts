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

/** The window's localStorage, or a seeded fake in tests. */
export const persistedStorageAtom: Atom.Atom<PersistedStorage | null> = Atom.keepAlive(Atom.readable(windowStorage))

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

/** A full or unavailable storage keeps the value in memory only. */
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

/** Read synchronously from storage, never hydrated by an effect, so the first render already shows the saved value. */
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
