import type { DirectorChatFacts } from '@watchtower/shared/schemas/director'
import { describe, expect, it } from 'vitest'

import { sendsByItself } from '../src/domain/director/autonomy.js'

const now = Date.parse('2026-12-30T10:00:00Z')
const chat: DirectorChatFacts = {
  taskId: 't-1' as never,
  conversationId: 'c-1' as never,
  projectId: 'p-1' as never,
  title: 'Chat',
  runId: 'r-1' as never,
  runStatus: 'completed',
  stoppedAt: '2026-12-30T09:59:00Z',
  accessMode: 'auto',
  pendingRequest: false,
  queued: false,
  activeDelegation: false,
  handled: false,
  checks: 0,
  checkAttempts: 0,
  stoppedByUser: false,
  directorMessages: 0,
}
const message = { outcome: 'message' as const, status: 'waiting' as const }
const autonomous = { mode: 'autonomous' as const }

describe('what Director sends by itself', () => {
  it('sends a message or a retry only in Autonomous', () => {
    expect(sendsByItself(autonomous, chat, message, now)).toBe(true)
    expect(sendsByItself(autonomous, { ...chat, runStatus: 'failed' }, { ...message, outcome: 'retry' }, now)).toBe(
      true,
    )
    expect(sendsByItself({ mode: 'learning' }, chat, message, now)).toBe(false)
    expect(sendsByItself({ mode: 'off' }, chat, message, now)).toBe(false)
    expect(sendsByItself(autonomous, chat, { ...message, outcome: 'needsUser' }, now)).toBe(false)
    expect(sendsByItself(autonomous, chat, { ...message, status: 'dismissed' }, now)).toBe(false)
  })

  it('leaves the fourth message in a row to the user', () => {
    expect(sendsByItself(autonomous, { ...chat, directorMessages: 2 }, message, now)).toBe(true)
    expect(sendsByItself(autonomous, { ...chat, directorMessages: 3 }, message, now)).toBe(false)
  })

  it.each([
    { runStatus: 'interrupted' as const },
    { runStatus: 'running' as const },
    { pendingRequest: true },
    { queued: true },
    { activeDelegation: true },
  ])('never writes to a chat where something else happens: %j', change => {
    expect(sendsByItself(autonomous, { ...chat, ...change }, message, now)).toBe(false)
  })
})
