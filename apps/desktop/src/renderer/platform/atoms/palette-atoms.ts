import * as Atom from 'effect/reactivity/Atom'

import type { PaletteContribution } from '@/renderer/platform/lib/palette.js'

export const paletteOpenAtom = Atom.keepAlive(Atom.make(false))

export const setPaletteOpenAtom = Atom.writable(
  get => get(paletteOpenAtom),
  (context, open: boolean) => context.set(paletteOpenAtom, open),
)

export const togglePaletteAtom = Atom.writable(
  get => get(paletteOpenAtom),
  context => context.set(paletteOpenAtom, !context.get(paletteOpenAtom)),
)

export const paletteContributionsAtom = Atom.keepAlive(
  Atom.make<ReadonlyMap<string, PaletteContribution>>(new Map<string, PaletteContribution>()),
)

/** Null withdraws the source. */
export const contributePaletteAtom = Atom.writable(
  get => get(paletteContributionsAtom),
  (context, update: { readonly source: string; readonly contribution: PaletteContribution | null }) => {
    const next = new Map(context.get(paletteContributionsAtom))
    if (update.contribution === null) next.delete(update.source)
    else next.set(update.source, update.contribution)
    context.set(paletteContributionsAtom, next)
  },
)
