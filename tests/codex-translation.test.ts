import {
  boundedNativeText,
  type CodexPendingAnswer,
  codexRequestTool,
  isTerminalEvent,
  notificationEvent,
  responseFor,
} from '../src/infrastructure/agent-harnesses/drivers/codex/translation.js'
import { describe, expect, it } from './support/effect.js'

const pending = (method: string, extra: Partial<CodexPendingAnswer> = {}): CodexPendingAnswer => ({
  method,
  questionOptions: new Map(),
  customQuestionIds: new Set(),
  ...extra,
})

describe('Codex notification translation', () => {
  it('maps turn lifecycle notifications and keeps the native turn id', () => {
    expect(notificationEvent('turn/started', {}, 'turn-1')).toEqual({ kind: 'turnStarted', nativeTurnId: 'turn-1' })
    expect(
      notificationEvent(
        'turn/completed',
        { threadId: 'thread', turn: { id: 'turn-1', status: 'completed' } },
        'turn-1',
      ),
    ).toEqual({
      kind: 'turnCompleted',
      nativeTurnId: 'turn-1',
    })
    expect(
      notificationEvent('turn/completed', { threadId: 'thread', turn: { id: 'turn-1', status: 'paused' } }, undefined),
    ).toEqual({
      kind: 'nativeNotice',
      message: 'Codex ended a turn with an unrecognized status; no success was inferred.',
    })
  })

  it('maps message, reasoning and command output deltas', () => {
    expect(
      notificationEvent('item/agentMessage/delta', { threadId: 'thread', delta: 'hi', itemId: 'm1' }, undefined),
    ).toEqual({
      kind: 'textDelta',
      text: 'hi',
      itemId: 'm1',
    })
    expect(notificationEvent('item/reasoning/textDelta', { threadId: 'thread', delta: 'think' }, undefined)).toEqual({
      kind: 'reasoningDelta',
      text: 'think',
    })
    expect(
      notificationEvent(
        'item/commandExecution/outputDelta',
        { threadId: 'thread', delta: 'out', itemId: 'cmd' },
        undefined,
      ),
    ).toEqual({
      kind: 'toolUpdated',
      toolCallId: 'cmd',
      output: 'out',
      append: true,
    })
  })

  it('treats completion, interruption and failure as terminal', () => {
    expect(isTerminalEvent({ kind: 'turnCompleted' })).toBe(true)
    expect(isTerminalEvent({ kind: 'turnInterrupted' })).toBe(true)
    expect(isTerminalEvent({ kind: 'turnFailed', message: 'x' })).toBe(true)
    expect(isTerminalEvent({ kind: 'textDelta', text: 'x' })).toBe(false)
  })
})

describe('Codex request answers', () => {
  it('answers command approvals with the native decision names', () => {
    const request = pending('item/commandExecution/requestApproval')
    expect(responseFor(request, { kind: 'approve' })).toEqual({ decision: 'accept' })
    expect(responseFor(request, { kind: 'approve', optionId: 'allow-session' })).toEqual({
      decision: 'acceptForSession',
    })
    expect(responseFor(request, { kind: 'deny' })).toEqual({ decision: 'decline' })
    expect(responseFor(request, { kind: 'cancel' })).toEqual({ decision: 'cancel' })
  })

  it('scopes a permission grant to the turn or the session', () => {
    const request = pending('item/permissions/requestApproval', { permissions: { network: true } })
    expect(responseFor(request, { kind: 'approve' })).toEqual({ permissions: { network: true }, scope: 'turn' })
    expect(responseFor(request, { kind: 'approve', optionId: 'allow-session' })).toEqual({
      permissions: { network: true },
      scope: 'session',
    })
    expect(responseFor(request, { kind: 'deny' })).toEqual({ permissions: {}, scope: 'turn' })
  })

  it('maps question answers to native option values and refuses unknown choices', () => {
    const request = pending('item/tool/requestUserInput', {
      questionOptions: new Map([['color', new Map([['Red', 'red']])]]),
    })
    expect(responseFor(request, { kind: 'answers', answers: { color: 'Red' } })).toEqual({
      answers: { color: { answers: ['red'] } },
    })
    expect(responseFor(request, { kind: 'answers', answers: { color: 'Blue' } })).toBeUndefined()
  })

  it('describes a command approval as tool metadata', () => {
    expect(
      codexRequestTool('item/commandExecution/requestApproval', {
        threadId: 'thread',
        turnId: 'turn',
        itemId: 'item',
        command: ['git', 'status'],
        cwd: '/repo',
      } as Parameters<typeof codexRequestTool>[1]),
    ).toEqual({ category: 'command', command: 'git status', cwd: '/repo' })
  })

  it('bounds native text by its UTF-8 size', () => {
    expect(boundedNativeText('short', 100)).toBe('short')
    expect(new TextEncoder().encode(boundedNativeText('é'.repeat(200), 100)).byteLength).toBeLessThanOrEqual(100)
  })
})
