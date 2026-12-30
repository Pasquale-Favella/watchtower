import type { WorkspaceChatMatch } from '@watchtower/shared/schemas/workspace-chat-search'
import type { WorkspaceProjectReadPage } from '@watchtower/shared/schemas/workspace-store'
import { useMemo } from 'react'

import { usePaletteQuery } from '@/renderer/platform/hooks/use-palette-commands.js'
import { useRemote } from '@/renderer/platform/hooks/use-remote-query.js'
import { remoteData, remoteErrorMessage } from '@/renderer/platform/lib/remote.js'

import type { WorkspaceRequest } from '../lib.js'
import { paletteChatSearchSlot, paletteProjectsSlot, paletteRecentChatsSlot } from './palette-search-atoms.js'

const RECENT_CHATS: WorkspaceRequest<'workspace:searchChats'> = { query: '' }
/** The most a page can hold. */
const PROJECTS: WorkspaceRequest<'workspace:listProjects'> = { options: { limit: 50 } }
const QUERY_MAX_LENGTH = 256

export interface PaletteChats {
  readonly chats: readonly WorkspaceChatMatch[]
  /** True when the server matched the chats against the query; otherwise they are stand-ins still to be matched. */
  readonly matched: boolean
  readonly searching: boolean
  readonly status: string | undefined
}

/** Reads only while the palette is open. The previous search, or the recent chats, stand in until a search answers. */
export function usePaletteChats(): PaletteChats {
  const { open, text, actionsOnly, settledText } = usePaletteQuery()
  const searching = text !== ''
  const wanted = open && !actionsOnly
  const query = settledText.slice(0, QUERY_MAX_LENGTH)
  const request = useMemo(() => (wanted && searching && query !== '' ? { query } : null), [wanted, searching, query])
  const recent = useRemote(paletteRecentChatsSlot, wanted ? RECENT_CHATS : null)
  const search = useRemote(paletteChatSearchSlot, request)
  const found = request === null ? undefined : remoteData(search)
  const current = found !== undefined && settledText === text
  const error = remoteErrorMessage(searching && request !== null ? search : recent)
  return {
    chats: found ?? remoteData(recent) ?? [],
    matched: current,
    searching,
    status: error ?? (wanted && !current && (searching || !remoteData(recent)) ? 'Loading chats…' : undefined),
  }
}

export function usePaletteProjects(): {
  readonly projects: WorkspaceProjectReadPage['items']
  readonly status: string | undefined
} {
  const { open } = usePaletteQuery()
  const remote = useRemote(paletteProjectsSlot, open ? PROJECTS : null)
  const page = remoteData(remote)
  const more = page?.nextAfterId ? `Only the first ${page.items.length} projects are listed.` : undefined
  return {
    projects: (page?.items ?? []).filter(project => !project.isScratch && !project.isCoach && !project.archivedAt),
    status: remoteErrorMessage(remote) ?? (page ? more : 'Loading projects…'),
  }
}
