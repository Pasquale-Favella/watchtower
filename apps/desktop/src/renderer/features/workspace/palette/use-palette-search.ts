import type { WorkspaceProjectReadPage } from '@watchtower/shared/schemas/workspace-store'
import { useMemo, useState } from 'react'

import { usePaletteQuery } from '@/renderer/platform/hooks/use-palette-commands.js'
import { useRemote } from '@/renderer/platform/hooks/use-remote-query.js'
import { remoteData, remoteErrorMessage } from '@/renderer/platform/lib/remote.js'

import type { WorkspaceRequest } from '../lib.js'
import { isUserProject } from '../projects/project-list-state.js'
import { paletteChatSearchSlot, paletteProjectsSlot, paletteRecentChatsSlot } from './palette-search-atoms.js'
import { type PaletteChats, paletteChats } from './palette-state.js'

const RECENT_CHATS: WorkspaceRequest<'workspace:searchChats'> = { query: '' }
/** The most a page can hold. */
const PROJECTS: WorkspaceRequest<'workspace:listProjects'> = { options: { limit: 50 } }
const QUERY_MAX_LENGTH = 256

/** Reads only while the palette is open. */
export function usePaletteChats(): PaletteChats {
  const { open, text, actionsOnly, settledText } = usePaletteQuery()
  const wanted = open && !actionsOnly
  const query = text === '' ? '' : settledText.slice(0, QUERY_MAX_LENGTH)
  const request = useMemo(() => (wanted && query !== '' ? { query } : null), [wanted, query])
  const recent = useRemote(paletteRecentChatsSlot, wanted ? RECENT_CHATS : null)
  const search = useRemote(paletteChatSearchSlot, request)
  const [previous, setPrevious] = useState<PaletteChats['chats'] | null>(null)
  const latest = request === null ? null : (remoteData(search) ?? previous)
  if (latest !== previous) setPrevious(latest)
  return paletteChats({ text, settledText, recent, search: request && search, previous })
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
    projects: (page?.items ?? []).filter(isUserProject),
    status: remoteErrorMessage(remote) ?? (page ? more : 'Loading projects…'),
  }
}
