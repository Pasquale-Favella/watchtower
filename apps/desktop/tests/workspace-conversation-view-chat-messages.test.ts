import type { WorkspaceConversationPageItem } from '@watchtower/shared/schemas/workspace-store'
import { describe, expect, it } from 'vitest'

import { projectConversationView } from '@/renderer/features/workspace/conversation/conversation-view.js'

const sender = {
  taskId: 'task-other' as never,
  conversationId: 'conversation-other' as never,
  runId: 'run-other' as never,
  title: 'Other chat',
  hop: 1,
}

const event = (
  sequence: number,
  kind: WorkspaceConversationPageItem['event']['kind'],
  data: Record<string, unknown>,
): WorkspaceConversationPageItem => ({
  event: {
    sequence,
    schemaVersion: 1,
    kind,
    runId: 'run-1' as never,
    taskId: 'task-1' as never,
    generation: 1,
    occurredAt: `2026-12-04T12:00:0${sequence}Z`,
    data,
  },
})

describe('chat messages in the timeline', () => {
  it('shows a chat message steered into a running turn where the agent received it', () => {
    const items: WorkspaceConversationPageItem[] = [
      {
        ...event(1, 'runQueued', {}),
        userMessage: { id: 'user:run-1', content: 'Ask the other chat', createdAt: '2026-12-04T12:00:01Z' },
      },
      event(2, 'driverEvent', { event: { kind: 'turnStarted' } }),
      event(3, 'driverEvent', { event: { kind: 'textDelta', text: 'Waiting for it.' } }),
      event(4, 'steerRecorded', { commandId: 'chat-steer:1', chatSender: sender, message: 'Here is the answer.' }),
      event(5, 'steerRecorded', { commandId: 'user-steer' }),
      event(6, 'driverEvent', { event: { kind: 'textDelta', text: 'Got it.' } }),
    ]

    const { entries } = projectConversationView(items)
    const shown = entries.filter(entry => entry.kind !== 'status')

    expect(shown.map(entry => entry.kind)).toEqual(['user', 'assistant', 'user', 'assistant'])
    expect(shown[2]).toMatchObject({
      kind: 'user',
      message: { origin: 'chat', chatSender: { title: 'Other chat' }, content: 'Here is the answer.' },
    })
  })
})
