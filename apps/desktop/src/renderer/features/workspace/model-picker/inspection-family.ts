import * as Atom from 'effect/reactivity/Atom'

/** Keyed atoms that stay in the registry for the window's session, so a result survives unmounting. */
export function keepAliveFamily<Key extends string, Member extends Atom.Atom<unknown>>(
  create: (key: Key) => Member,
): (key: Key) => Member {
  return Atom.family((key: Key) => Atom.keepAlive(create(key)))
}
