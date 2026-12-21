import * as Atom from 'effect/reactivity/Atom'

export const workspaceProjectDialogOpenAtom = Atom.keepAlive(Atom.make(false))
