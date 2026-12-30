import type { DirectorChatFacts } from '@watchtower/shared/schemas/director'
import { describe, expect, it } from '@watchtower/test-support/effect'

import {
  automaticallyChecked,
  DIRECTOR_MAX_IDLE_MS,
  directorSkip,
  stoppedChats,
} from '../src/domain/director/stopped-chats.js'

const IDLE_MS = 3 * 60_000
const now = Date.parse('2026-12-30T10:00:00Z')
const stoppedFor = (ms: number) => new Date(now - ms).toISOString()
const chat = {
  taskId: 't-1',
  conversationId: 'c-1',
  projectId: 'p-1',
  title: 'Chat',
  runId: 'run-1',
  runStatus: 'completed',
  stoppedAt: stoppedFor(IDLE_MS),
  accessMode: 'auto',
  stoppedByUser: false,
  pendingRequest: false,
  queued: false,
  activeDelegation: false,
  handled: false,
  checks: 0,
  checkAttempts: 0,
  directorMessages: 0,
} as unknown as DirectorChatFacts

describe('chats Director may look at', () => {
  it('takes a completed or failed chat once it has been still long enough', () => {
    expect(directorSkip(chat, now)).toBeNull()
    expect(directorSkip({ ...chat, runStatus: 'failed' }, now)).toBeNull()
    expect(directorSkip(chat, now, 10)).toBe('recent')
  })

  it.each([
    [{ runStatus: 'running' }, 'not-stopped'],
    [{ runStatus: 'interrupted' }, 'not-stopped'],
    [{ runStatus: 'uncertain' }, 'not-stopped'],
    [{ runStatus: 'recoveryRequired' }, 'not-stopped'],
    [{ stoppedByUser: true }, 'stopped-by-user'],
    [{ pendingRequest: true }, 'pending-request'],
    [{ queued: true }, 'queued-message'],
    [{ activeDelegation: true }, 'active-delegation'],
    [{ handled: true }, 'already-handled'],
    [{ stoppedAt: stoppedFor(IDLE_MS - 1) }, 'recent'],
    [{ stoppedAt: stoppedFor(DIRECTOR_MAX_IDLE_MS + 1) }, 'old'],
  ] as const)('leaves %o alone: %s', (change, reason) => {
    const skipped = { ...chat, ...change } as DirectorChatFacts
    expect(directorSkip(skipped, now)).toBe(reason)
    expect(stoppedChats([skipped, chat], now)).toEqual([chat])
  })

  it('gives up on a turn after two automatic checks, and takes the least tried chats first', () => {
    const checked = (taskId: string, checks: number, failed = 0) => ({
      ...chat,
      taskId: taskId as never,
      checks,
      checkAttempts: checks + failed,
    })
    const order = automaticallyChecked([checked('t-a', 0, 3), checked('t-b', 2), checked('t-c', 0), checked('t-d', 1)])
    expect(order.map(item => item.taskId)).toEqual(['t-c', 't-d', 't-a'])
  })
})
