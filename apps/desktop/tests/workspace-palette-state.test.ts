import type { AgentRun } from '@watchtower/shared/schemas/execution'
import type { WorkspaceChatMatch } from '@watchtower/shared/schemas/workspace-chat-search'
import { describe, expect, it } from 'vitest'

import { isChatArchiveBlocked, paletteChats } from '@/renderer/features/workspace/palette/palette-state.js'
import { type Remote, remoteLoading } from '@/renderer/platform/lib/remote.js'

const ready = (title: string): Remote<readonly WorkspaceChatMatch[]> => ({
  _tag: 'Ready',
  data: [{ taskId: title, projectId: 'P', projectName: 'P', title, activityAt: '' } as unknown as WorkspaceChatMatch],
  refreshing: false,
  staleError: null,
})
const failed: Remote<readonly WorkspaceChatMatch[]> = { _tag: 'Failed', error: { kind: 'failed', message: 'No luck' } }

describe('paletteChats', () => {
  const recent = ready('recent')

  it('lists the recent chats while nothing is typed', () => {
    expect(paletteChats({ text: '', settledText: '', recent, search: null, previous: null })).toMatchObject({
      chats: [{ title: 'recent' }],
      searching: false,
      status: undefined,
    })
  })

  it.each([
    ['loading', remoteLoading, 'Loading chats…'],
    ['failed', failed, 'No luck'],
  ])('never presents stand-ins as matches while the search is %s', (_state, search, status) => {
    expect(paletteChats({ text: 'zebra', settledText: 'zebra', recent, search, previous: null })).toMatchObject({
      matched: false,
      status,
    })
  })

  it('counts an answer as matched only for the text it was asked for', () => {
    const search = ready('found')
    expect(paletteChats({ text: 'fix', settledText: 'fix', recent, search, previous: null })).toMatchObject({
      chats: [{ title: 'found' }],
      matched: true,
      status: undefined,
    })
    expect(paletteChats({ text: 'fix it', settledText: 'fix', recent, search, previous: null })).toMatchObject({
      chats: [{ title: 'found' }],
      matched: false,
    })
  })
})

describe('paletteChats between two searches', () => {
  it('keeps what the search before it found, then the recent chats, until the new one answers', () => {
    const input = { text: 'dialog', settledText: 'dialog', recent: ready('recent'), search: remoteLoading }
    const { data: previous } = ready('older') as { data: readonly WorkspaceChatMatch[] }
    expect(paletteChats({ ...input, previous })).toMatchObject({
      chats: [{ title: 'older' }, { title: 'recent' }],
      matched: false,
    })
    expect(paletteChats({ ...input, recent: ready('older'), previous }).chats).toHaveLength(1)
    expect(paletteChats({ ...input, search: ready('found'), previous }).chats).toMatchObject([{ title: 'found' }])
    expect(paletteChats({ ...input, text: '', previous }).chats).toMatchObject([{ title: 'recent' }])
  })
})

describe('isChatArchiveBlocked', () => {
  const run = (status: AgentRun['status']) => ({ status }) as AgentRun
  const idle = { archived: false, runs: [], delegations: [] }

  it('blocks on a live Run or an unsettled Delegated Task', () => {
    expect(isChatArchiveBlocked({ ...idle, runs: [run('running')] })).toBe(true)
    expect(isChatArchiveBlocked({ ...idle, delegations: [{ settledAt: null }] })).toBe(true)
  })

  it('leaves an uncertain Run to the store and never blocks unarchiving', () => {
    expect(isChatArchiveBlocked({ ...idle, runs: [run('uncertain')] })).toBe(false)
    expect(isChatArchiveBlocked({ archived: true, runs: [], delegations: [{ settledAt: null }] })).toBe(false)
  })
})
