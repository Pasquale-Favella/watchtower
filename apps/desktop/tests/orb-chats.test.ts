import type { AgentRequest } from '@watchtower/shared/schemas/execution'
import type { OrbPlacement } from '@watchtower/shared/schemas/orb'
import { EMPTY_ORB_CHATS, type OrbAttention, type OrbChat, type OrbChats } from '@watchtower/shared/schemas/orb-chats'
import * as AtomRegistry from 'effect/reactivity/AtomRegistry'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'

import {
  answerStatesAtom,
  applyPanelChats,
  applyPanelPlacement,
  orbDraftAtom,
  panelViewAtom,
  shownItemAtom,
} from '../src/renderer/orb/chats-atoms.js'
import { itemKey, orbArcs, orbItems, orbView } from '../src/renderer/orb/chats-view.js'

const AWAY = Date.parse('2026-01-01T12:00:00.000Z')
const summary = EMPTY_ORB_CHATS.summary
const folded: OrbPlacement = { expanded: false, peek: false, horizontal: 'right', vertical: 'bottom', awaySince: AWAY }
const open: OrbPlacement = { ...folded, expanded: true }

const chat = (id: string, since = '2026-01-01T12:05:00.000Z'): OrbChat => ({
  taskId: id as OrbChat['taskId'],
  conversationId: `chat-${id}` as OrbChat['conversationId'],
  projectId: 'project' as OrbChat['projectId'],
  projectName: 'Project',
  title: id,
  since,
})
const request = (id: string, requestId = 'r1'): OrbAttention => ({
  _tag: 'Request',
  ...chat(id),
  kind: 'approval',
  text: 'Run it?',
  request: {
    requestId,
    runId: 'run' as AgentRequest['runId'],
    generation: 1,
    kind: 'approval',
    prompt: 'Run it?',
    questions: [],
  },
})
const alert = (id: string): OrbAttention => ({ _tag: 'Alert', ...chat(id) })
const proposal = (id: string): OrbAttention => ({
  _tag: 'Proposal',
  ...chat(id),
  proposalId: `proposal-${id}` as Extract<OrbAttention, { _tag: 'Proposal' }>['proposalId'],
  outcome: 'message',
  reason: 'It asked.',
  excerpt: 'Shall I?',
  message: 'Yes.',
})
const chats = (...attention: OrbAttention[]): OrbChats => ({ ...EMPTY_ORB_CHATS, attention })

describe('orb view', () => {
  it('shows the most urgent reason and counts every chat that waits', () => {
    const view = orbView({ ...summary, questions: 1, proposals: 2, working: 3 }, AWAY)
    expect(view.look).toEqual({ tone: 'indigo', mood: 'question', character: 'watchtower' })
    expect(view.waiting).toBe(3)
    expect(view.status).toBe('3 chats need you')
    expect(orbView({ ...summary, proposals: 1 }, AWAY).look?.character).toBe('director')
  })

  it('stays quiet about work in progress and about what ended before the user left', () => {
    const ended = [{ failed: true, since: '2026-01-01T11:59:00.000Z' }]
    const view = orbView({ ...summary, working: 1, ended }, AWAY)
    expect(view).toEqual({ look: null, waiting: 0, segments: [{ tone: 'blue', chats: 1 }], status: '1 chat working' })
    expect(orbView({ ...summary, ended }, null).segments).toEqual([])
  })

  it('tells a failed chat from a finished one', () => {
    const since = '2026-01-01T12:01:00.000Z'
    const ended = [
      { failed: true, since },
      { failed: false, since },
    ]
    const view = orbView({ ...summary, ended }, AWAY)
    expect(view.look?.tone).toBe('red')
    expect(view.waiting).toBe(1)
    expect(view.segments).toEqual([
      { tone: 'red', chats: 1 },
      { tone: 'quiet', chats: 1 },
    ])
  })

  it('draws one arc for each chat, then one for each state when there are too many', () => {
    expect(
      orbArcs(
        [
          { tone: 'amber', chats: 2 },
          { tone: 'blue', chats: 6 },
        ],
        true,
      ),
    ).toHaveLength(8)
    const [few, many] = orbArcs(
      [
        { tone: 'amber', chats: 2 },
        { tone: 'blue', chats: 18 },
      ],
      true,
    )
    expect(few?.tone).toBe('amber')
    expect(many?.length).toBeGreaterThan((few?.length ?? 0) * 8)
  })

  it('puts failed chats before what Director proposes', () => {
    const items = orbItems(
      { ...chats(request('a'), alert('b'), proposal('c')), failed: [chat('d'), chat('e', '2026-01-01T11:00:00.000Z')] },
      AWAY,
    )
    expect(items.map(item => item.taskId)).toEqual(['a', 'b', 'd', 'c'])
  })
})

describe('orb panel state', () => {
  let registry: AtomRegistry.AtomRegistry
  beforeEach(() => (registry = AtomRegistry.make()))
  afterEach(() => registry.dispose())
  const shown = () => registry.get(shownItemAtom).item?.taskId

  it('opens on what needs the user, else on spend, and keeps that view while open', () => {
    applyPanelPlacement(registry, open)
    applyPanelChats(registry, chats(request('a')))
    expect(registry.get(panelViewAtom)).toBe('spend')
    applyPanelPlacement(registry, folded)
    applyPanelPlacement(registry, open)
    expect(registry.get(panelViewAtom)).toBe('now')
    applyPanelChats(registry, EMPTY_ORB_CHATS)
    expect(registry.get(panelViewAtom)).toBe('now')
  })

  it('never swaps the item on screen for a more urgent one', () => {
    applyPanelChats(registry, chats(proposal('a')))
    applyPanelPlacement(registry, open)
    applyPanelChats(registry, chats(request('b'), proposal('a')))
    expect(shown()).toBe('a')
    applyPanelChats(registry, chats(request('b')))
    expect(shown()).toBe('b')
  })

  it('returns to the item with an unsent reply, and drops the reply with its item', () => {
    applyPanelChats(registry, chats(request('b'), proposal('a')))
    applyPanelPlacement(registry, open)
    expect(shown()).toBe('b')
    const key = itemKey(proposal('a'))
    registry.set(orbDraftAtom, { key, text: 'No, wait' })
    applyPanelPlacement(registry, folded)
    applyPanelPlacement(registry, open)
    expect(shown()).toBe('a')
    applyPanelChats(registry, chats(request('b')))
    expect(registry.get(orbDraftAtom)).toBeNull()
  })

  it('treats the next request of a chat as another item', () => {
    applyPanelChats(registry, chats(request('a', 'r1')))
    registry.set(answerStatesAtom, { [itemKey(request('a', 'r1'))]: 'sending' })
    applyPanelChats(registry, chats(request('a', 'r2')))
    expect(registry.get(answerStatesAtom)).toEqual({})
  })
})
