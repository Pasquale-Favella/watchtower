import { createElement, type ReactNode } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it } from 'vitest'

import { TooltipProvider } from '@/renderer/components/ui/tooltip.js'
import type { ConversationTurnActions } from '@/renderer/features/workspace/conversation/use-conversation-turn-actions.js'
import { AssistantTurnEnd } from '@/renderer/features/workspace/conversation/WorkspaceConversation.js'
import {
  MessageActions,
  MessageActionsCopy,
  MessageActionsFork,
  MessageActionsReply,
  MessageActionsTime,
} from '@/renderer/features/workspace/timeline/MessageActions.js'
import { isTurnRevealed, turnIdOf } from '@/renderer/features/workspace/timeline/use-turn-hover-group.js'

const none = () => undefined
const render = (node: ReactNode) => renderToStaticMarkup(createElement(TooltipProvider, null, node))
/** The opening tag of the element carrying a slot, to read its attributes. */
const tagOf = (markup: string, slot: string) =>
  new RegExp(`<[a-z]+[^>]*data-slot="${slot}"[^>]*>`).exec(markup)?.[0] ?? ''

function turn(status: 'completed' | 'active' | 'failed', text = 'It starts in lexer.ts.') {
  return {
    kind: 'assistant',
    id: 'turn-1',
    runId: 'run-1',
    generation: 1,
    nativeTurnId: null,
    sequence: 3,
    occurredAt: '2026-10-29T10:00:02Z',
    run: { runId: 'run-1', status },
    blocks: text ? [{ kind: 'text', id: 'text-1', text }] : [],
    audit: [],
  } as never
}

function actions(overrides: Partial<ConversationTurnActions> = {}): ConversationTurnActions {
  return { origin: null, forksByRunId: new Map(), forkingRunId: null, fork: none, reply: none, ...overrides }
}

describe('message action row', () => {
  it('composes its parts with slots, names each action and stays hidden until hover or focus', () => {
    const markup = render(
      createElement(
        MessageActions,
        null,
        createElement(MessageActionsTime, { timestamp: '2026-10-29T10:00:02Z' }),
        createElement(MessageActionsCopy, { text: 'Answer', label: 'Copy response' }),
        createElement(MessageActionsFork, { onFork: none }),
        createElement(MessageActionsReply, { onReply: none }),
      ),
    )
    expect(markup).toContain('data-slot="message-actions"')
    expect(markup).toMatch(/opacity-0[^"]*group-focus-within\/message:opacity-100[^"]*group-hover\/message:opacity-100/)
    // As before the compound: no rule shows the row without hover or focus, and no wrapper sits between the row and
    // its copy button, so the button's parent is the hidden row.
    expect(markup).not.toContain('pointer-coarse')
    expect(markup).toMatch(/<button[^>]*data-slot="message-actions-copy"/)
    const order = ['message-actions-time', 'message-actions-copy', 'message-actions-fork', 'message-actions-reply']
    const positions = order.map(slot => markup.indexOf(`data-slot="${slot}"`))
    expect(positions.every(position => position >= 0)).toBe(true)
    expect(positions).toEqual(positions.toSorted((left, right) => left - right))
    expect(markup).toContain('aria-label="Fork from this response"')
    expect(markup).toContain('aria-label="Reply to this response"')
    expect(markup).toContain('aria-label="Copy response"')
  })

  it('shows a busy fork and leaves out copy for empty text', () => {
    const markup = render(
      createElement(
        MessageActions,
        null,
        createElement(MessageActionsCopy, { text: '', label: 'Copy response' }),
        createElement(MessageActionsFork, { onFork: none, busy: true }),
      ),
    )
    expect(markup).not.toContain('message-actions-copy')
    const fork = tagOf(markup, 'message-actions-fork')
    expect(fork).toContain('aria-label="Forking this response…"')
    expect(fork).toContain('aria-busy="true"')
    expect(fork).toContain('disabled=""')
  })
})

describe('assistant turn actions', () => {
  it('offers fork and reply beside copy under a finished response', () => {
    const markup = render(createElement(AssistantTurnEnd, { entry: turn('completed'), actions: actions() }))
    expect(markup).toContain('data-slot="message-actions-copy"')
    expect(markup).toContain('data-slot="message-actions-fork"')
    expect(markup).toContain('data-slot="message-actions-reply"')
  })

  it('waits for a streaming response to finish and needs text to quote', () => {
    const streaming = render(createElement(AssistantTurnEnd, { entry: turn('active'), actions: actions() }))
    expect(streaming).not.toContain('message-actions-fork')
    expect(streaming).not.toContain('message-actions-reply')
    const empty = render(createElement(AssistantTurnEnd, { entry: turn('failed', ''), actions: actions() }))
    expect(empty).not.toContain('message-actions-fork')
  })

  it('reveals the action row when another row of the response is hovered or focused', () => {
    const hidden = tagOf(
      render(createElement(AssistantTurnEnd, { entry: turn('completed'), actions: actions() })),
      'message-actions',
    )
    expect(hidden).not.toContain('data-turn-hover')
    expect(hidden).toContain('data-[turn-hover]:opacity-100')
    const markup = render(
      createElement(AssistantTurnEnd, { entry: turn('completed'), actions: actions(), revealed: true }),
    )
    expect(markup).toContain('data-turn-id="turn-1"')
    expect(tagOf(markup, 'message-actions')).toContain('data-turn-hover=""')
  })

  it('leaves out what the chat does not offer, and holds other forks while one runs', () => {
    const readOnly = render(
      createElement(AssistantTurnEnd, {
        entry: turn('completed'),
        actions: actions({ fork: undefined, reply: undefined }),
      }),
    )
    expect(readOnly).toContain('message-actions-copy')
    expect(readOnly).not.toContain('message-actions-fork')
    expect(readOnly).not.toContain('message-actions-reply')
    const other = render(
      createElement(AssistantTurnEnd, { entry: turn('completed'), actions: actions({ forkingRunId: 'run-0' }) }),
    )
    const fork = tagOf(other, 'message-actions-fork')
    expect(fork).toContain('disabled=""')
    expect(fork).not.toContain('aria-busy')
  })
})

describe('response hover group', () => {
  /** A stand-in for a DOM element: its nearest ancestor carrying the turn id. */
  const inside = (turnId: string | null) =>
    ({
      closest: (selector: string) =>
        selector === '[data-turn-id]' && turnId !== null ? { getAttribute: () => turnId } : null,
    }) as unknown as EventTarget

  it('finds the response an event lands in through the nearest row that carries its turn id', () => {
    expect(turnIdOf(inside('turn-1'))).toBe('turn-1')
    expect(turnIdOf(inside(null))).toBeNull()
    expect(turnIdOf(null)).toBeNull()
    expect(turnIdOf({} as EventTarget)).toBeNull()
  })

  it('reveals the turn under the pointer and the turn holding focus, and no other', () => {
    expect(isTurnRevealed({ hovered: 'turn-1', focused: null }, 'turn-1')).toBe(true)
    expect(isTurnRevealed({ hovered: null, focused: 'turn-1' }, 'turn-1')).toBe(true)
    expect(isTurnRevealed({ hovered: 'turn-2', focused: 'turn-3' }, 'turn-1')).toBe(false)
    expect(isTurnRevealed({ hovered: null, focused: null }, 'turn-1')).toBe(false)
  })
})
