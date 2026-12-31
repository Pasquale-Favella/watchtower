import type { AgentRun } from '@watchtower/shared/schemas/execution'
import type { WorkspaceChatMatch } from '@watchtower/shared/schemas/workspace-chat-search'

import { type Remote, remoteData, remoteErrorMessage } from '@/renderer/platform/lib/remote.js'

import { isRunActive } from '../composer/composer-state.js'

export interface PaletteChats {
  readonly chats: readonly WorkspaceChatMatch[]
  /** True when the server matched the chats against the query; otherwise they are stand-ins still to be matched. */
  readonly matched: boolean
  readonly searching: boolean
  readonly status: string | undefined
}

/** The chats of the search before it and the recent ones stand in until the search for `text` answers. */
export function paletteChats(input: {
  readonly text: string
  readonly settledText: string
  readonly recent: Remote<readonly WorkspaceChatMatch[]>
  /** The search for `settledText`; null when none was asked for. */
  readonly search: Remote<readonly WorkspaceChatMatch[]> | null
  /** What the latest search to answer found; null when none has since the user began to type. */
  readonly previous: readonly WorkspaceChatMatch[] | null
}): PaletteChats {
  const searching = input.text !== ''
  const recent = remoteData(input.recent)
  const found = searching && input.search ? remoteData(input.search) : null
  const previous = (searching && input.previous) || []
  const previousIds = new Set(previous.map(chat => chat.taskId))
  const standIns = [...previous, ...(recent ?? []).filter(chat => !previousIds.has(chat.taskId))]
  const matched = found !== null && input.settledText === input.text
  const error = remoteErrorMessage(searching && input.search ? input.search : input.recent)
  const loading = searching ? !matched : recent === null
  return {
    chats: found ?? standIns,
    matched,
    searching,
    status: error ?? (loading ? 'Loading chats…' : undefined),
  }
}

/**
 * Archiving stops at a live Run of the chat or of its Delegated Tasks. A Run left uncertain is not counted: only the
 * store knows whether its dispatch settled, and it refuses the archive when it did not.
 */
export function isChatArchiveBlocked(input: {
  readonly archived: boolean
  readonly runs: readonly AgentRun[]
  readonly delegations: readonly { readonly settledAt: string | null }[]
}): boolean {
  return !input.archived && (input.runs.some(isRunActive) || input.delegations.some(item => item.settledAt === null))
}
