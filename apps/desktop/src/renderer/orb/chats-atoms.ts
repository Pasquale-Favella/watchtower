import type { OrbPlacement } from '@watchtower/shared/schemas/orb'
import { EMPTY_ORB_CHATS, type OrbChats, type OrbSummary } from '@watchtower/shared/schemas/orb-chats'
import * as Atom from 'effect/reactivity/Atom'
import type * as AtomRegistry from 'effect/reactivity/AtomRegistry'

import { endedWhileAway, itemKey, orbItems } from '@/renderer/orb/chats-view.js'
import { placementAtom } from '@/renderer/orb/placement-atoms.js'

/** The orb window's; the panel has the chats themselves. */
export const orbSummaryAtom = Atom.keepAlive(Atom.make<OrbSummary>(EMPTY_ORB_CHATS.summary))
export const orbChatsAtom = Atom.keepAlive(Atom.make<OrbChats>(EMPTY_ORB_CHATS))
export const orbItemsAtom = Atom.readable(get => orbItems(get(orbChatsAtom), get(placementAtom).awaySince))

export const readyChatsAtom = Atom.readable(
  get =>
    endedWhileAway(get(orbChatsAtom).summary.ended, get(placementAtom).awaySince).filter(chat => !chat.failed).length,
)

export type PanelView = 'now' | 'spend'
/** Null while the panel is folded: it opens on what matters then. */
const chosenViewAtom = Atom.keepAlive(Atom.make<PanelView | null>(null))
export const panelViewAtom = Atom.writable(
  (get): PanelView => get(chosenViewAtom) ?? (get(orbItemsAtom).length > 0 ? 'now' : 'spend'),
  (context, view: PanelView) => context.set(chosenViewAtom, view),
)

const chosenItemAtom = Atom.keepAlive(Atom.make<string | null>(null))
export const shownItemAtom = Atom.writable(
  get => {
    const items = get(orbItemsAtom)
    const chosen = get(chosenItemAtom)
    const index = Math.max(
      items.findIndex(item => itemKey(item) === chosen),
      0,
    )
    return { index, total: items.length, item: items[index] ?? null }
  },
  (context, index: number) => {
    const item = context.get(orbItemsAtom)[index]
    if (item) context.set(chosenItemAtom, itemKey(item))
  },
)

export interface OrbDraft {
  readonly key: string
  readonly text: string
}
/** Outlives a fold, which any click outside the panel causes. */
export const orbDraftAtom = Atom.keepAlive(Atom.make<OrbDraft | null>(null))

export type AnswerState = 'sending' | 'failed'
export const answerStatesAtom = Atom.keepAlive(Atom.make<Readonly<Record<string, AnswerState>>>({}))

/** Keeps the item on screen in place, so a more urgent one never slides under the pointer. */
function holdShownItem(registry: AtomRegistry.AtomRegistry): void {
  const { item } = registry.get(shownItemAtom)
  registry.set(chosenItemAtom, item && itemKey(item))
}

export function applyPanelPlacement(registry: AtomRegistry.AtomRegistry, placement: OrbPlacement): void {
  const opening = placement.expanded && !registry.get(placementAtom).expanded
  registry.set(placementAtom, placement)
  registry.set(chosenViewAtom, placement.expanded ? registry.get(panelViewAtom) : null)
  if (opening) registry.set(chosenItemAtom, registry.get(orbDraftAtom)?.key ?? null)
  if (placement.expanded) holdShownItem(registry)
}

export function applyPanelChats(registry: AtomRegistry.AtomRegistry, chats: OrbChats): void {
  registry.set(orbChatsAtom, chats)
  const keys = new Set(registry.get(orbItemsAtom).map(itemKey))
  const draft = registry.get(orbDraftAtom)
  if (draft && !keys.has(draft.key)) registry.set(orbDraftAtom, null)
  registry.update(answerStatesAtom, states =>
    Object.fromEntries(Object.entries(states).filter(([key]) => keys.has(key))),
  )
  if (registry.get(placementAtom).expanded) holdShownItem(registry)
}
