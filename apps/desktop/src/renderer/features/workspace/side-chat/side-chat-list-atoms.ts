import type { TaskId } from '@watchtower/shared/schemas/workspace'
import type { SideChatBinding } from '@watchtower/shared/schemas/workspace-side-chats'
import * as Option from 'effect/Option'
import * as AsyncResult from 'effect/reactivity/AsyncResult'
import * as Atom from 'effect/reactivity/Atom'

import { workspaceTaskSnapshotForSideChat } from '../workspace-atoms.js'
import { sideChatListAtom, type SideChatTabInfo, sideChatTabsAtom } from './side-chat-atoms.js'
import { sideChatTabState } from './status.js'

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

/**
 * How many of the listed side chats run, keyed by the JSON array of their Task ids. Each side chat row reads its Task's
 * snapshot slot (`useWorkspaceSideChatSnapshot`); this counts from the same slots, so a row that leaves stops counting.
 */
export const sideChatRunningCountAtom = Atom.family((taskIdsKey: string) =>
  Atom.readable(get => {
    const taskIds = JSON.parse(taskIdsKey) as readonly TaskId[]
    return taskIds.filter(taskId => {
      const snapshot = get(workspaceTaskSnapshotForSideChat(taskId).resultAtom)
      const runs = Option.getOrUndefined(AsyncResult.value(snapshot))?.runs ?? []
      return sideChatTabState({ runs, pendingRequestKind: null }) === 'running'
    }).length
  }),
)
