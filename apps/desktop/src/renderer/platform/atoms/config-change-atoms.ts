import * as Atom from 'effect/reactivity/Atom'

export const configInvalidationRevisionAtom = Atom.keepAlive(Atom.make(0))

/** The reset invalidation of this generation has already been applied in this window. */
export const appliedLedgerGenerationAtom = Atom.keepAlive(Atom.make(0))
