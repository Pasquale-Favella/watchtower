import * as AsyncResult from 'effect/reactivity/AsyncResult'
import * as Atom from 'effect/reactivity/Atom'

import type { TaskId } from '@/shared/schemas/workspace.js'
import type { SideChatBinding } from '@/shared/schemas/workspace-side-chats.js'

import { sideChatListAtom, type SideChatTabInfo, sideChatTabsAtom } from './side-chat-atoms.js'

type SideChatList = { readonly items: readonly SideChatBinding[] }

/** Puts each open pane's published title in place of the stored one; an unchanged list keeps its identity. */
function withLiveTitles<List extends SideChatList>(list: List, tabs: Readonly<Record<string, SideChatTabInfo>>): List {
  const live = (item: SideChatBinding) => tabs[item.id]?.title
  if (!list.items.some(item => live(item) && live(item) !== item.title)) return list
  return {
    ...list,
    items: list.items.map(item => {
      const title = live(item)
      return title && title !== item.title ? { ...item, title } : item
    }),
  }
}

/**
 * The parent's side chat list as the details panel shows it: an open side chat's live title (published by its pane)
 * is derived into the list instead of re-reading the list on every title change.
 */
export const sideChatListWithLiveTitlesAtom = Atom.family((parentTaskId: TaskId) =>
  Atom.readable(get => {
    const tabs = get(sideChatTabsAtom)
    return AsyncResult.map(get(sideChatListAtom(parentTaskId)), list => withLiveTitles(list, tabs))
  }),
)
