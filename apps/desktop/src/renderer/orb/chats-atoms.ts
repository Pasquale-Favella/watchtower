import type { OrbPlacement } from '@watchtower/shared/schemas/orb'
import { EMPTY_ORB_CHATS, type OrbChats, type OrbSummary } from '@watchtower/shared/schemas/orb-chats'
import * as Atom from 'effect/reactivity/Atom'
import type * as AtomRegistry from 'effect/reactivity/AtomRegistry'

import { endedWhileAway, itemKey, orbItems } from '@/renderer/orb/chats-view.js'
import { placementAtom } from '@/renderer/orb/placement-atoms.js'

/** The orb window's; the panel has the chats themselves. */
export const orbSummaryAtom = Atom.keepAlive(Atom.make<OrbSummary>(EMPTY_ORB_CHATS.summary))
export const orbChatsAtom = Atom.keepAlive(Atom.make<OrbChats>(EMPTY_ORB_CHATS))
const chatsLoadedAtom = Atom.keepAlive(Atom.make(false))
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

type Drafts = Readonly<Record<string, string>>
/** Unsent replies by item, the last edited one last. They outlive a fold, which any click outside causes. */
export const orbDraftsAtom = Atom.keepAlive(Atom.make<Drafts>({}))

/** Null drops the draft. */
export function writeDraft(registry: AtomRegistry.AtomRegistry, key: string, text: string | null): void {
  registry.update(orbDraftsAtom, drafts => {
    const others = Object.entries(drafts).filter(([other]) => other !== key)
    return Object.fromEntries(text === null ? others : [...others, [key, text]])
  })
}

const keepKeys = <T>(record: Readonly<Record<string, T>>, keys: ReadonlySet<string>) =>
  Object.fromEntries(Object.entries(record).filter(([key]) => keys.has(key)))

export type AnswerState = 'sending' | 'failed'
export const answerStatesAtom = Atom.keepAlive(Atom.make<Readonly<Record<string, AnswerState>>>({}))

/** Keeps the item on screen in place, so a more urgent one never slides under the pointer. */
function holdShownItem(registry: AtomRegistry.AtomRegistry): void {
  const { item } = registry.get(shownItemAtom)
  registry.set(chosenItemAtom, item && itemKey(item))
}

/** The view an open panel shows stays, and it is chosen only once the chats are known. */
function holdView(registry: AtomRegistry.AtomRegistry): void {
  if (registry.get(chatsLoadedAtom)) registry.set(chosenViewAtom, registry.get(panelViewAtom))
}

export function applyPanelPlacement(registry: AtomRegistry.AtomRegistry, placement: OrbPlacement): void {
  const opening = placement.expanded && !registry.get(placementAtom).expanded
  registry.set(placementAtom, placement)
  if (!placement.expanded) {
    registry.set(chosenViewAtom, null)
    return
  }
  if (opening) {
    const states = registry.get(answerStatesAtom)
    const unsent = Object.keys(registry.get(orbDraftsAtom)).filter(key => states[key] !== 'failed')
    registry.set(chosenItemAtom, unsent.at(-1) ?? null)
  }
  holdView(registry)
  holdShownItem(registry)
}

export function applyPanelChats(registry: AtomRegistry.AtomRegistry, chats: OrbChats): void {
  registry.set(orbChatsAtom, chats)
  registry.set(chatsLoadedAtom, true)
  const keys = new Set(registry.get(orbItemsAtom).map(itemKey))
  registry.update(orbDraftsAtom, drafts => keepKeys(drafts, keys))
  registry.update(answerStatesAtom, states => keepKeys(states, keys))
  if (!registry.get(placementAtom).expanded) return
  holdView(registry)
  holdShownItem(registry)
}
