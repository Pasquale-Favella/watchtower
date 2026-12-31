import type { AgentGoalState } from '@watchtower/shared/schemas/execution'
import type { AgentRunId, AgentSessionId } from '@watchtower/shared/schemas/workspace'
import { describe, expect, it } from '@watchtower/test-support/effect'

import {
  boundedNativeText,
  codexGoalSettlement,
  type CodexPendingAnswer,
  codexRequestTool,
  isTerminalEvent,
  notificationEvent,
  reduceCodexTurn,
  responseFor,
  reviewCodexRequest,
} from '../src/agent-harnesses/drivers/codex/translation.js'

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

  const promptOf = (method: string, details: object) => {
    const review = reviewCodexRequest({
      method,
      nativeId: 1,
      details: { threadId: 'thread', turnId: 'turn', ...details },
      session: { nativeSessionId: 'thread', sessionId: 'session' as AgentSessionId },
      run: { id: 'run' as AgentRunId, generation: 1, nativeTurnId: 'turn', failed: false },
      pendingCount: 0,
    })
    return review._tag === 'Pending' && review.event.kind === 'requestPending' ? review.event.request.prompt : undefined
  }

  it('names the extra access that a command asks for', () => {
    expect(
      promptOf('item/commandExecution/requestApproval', {
        command: 'curl https://example.com',
        additionalPermissions: { fileSystem: { write: ['/'] } },
        networkApprovalContext: { host: 'example.com' },
      }),
    ).toBe(
      'curl https://example.com\nExtra permissions: {"fileSystem":{"write":["/"]}}\nNetwork access: {"host":"example.com"}',
    )
  })

  it('does not call a question a permission', () => {
    const questions = [{ id: 'q', question: 'Which color?', header: 'Color' }]
    expect(promptOf('item/tool/requestUserInput', { questions })).toBe('Which color?')
  })

  it('bounds native text by its UTF-8 size', () => {
    expect(boundedNativeText('short', 100)).toBe('short')
    expect(new TextEncoder().encode(boundedNativeText('é'.repeat(200), 100)).byteLength).toBeLessThanOrEqual(100)
  })
})

const turnContext = { nativeSessionId: 'thread', generation: 1 }
const goal = (status: AgentGoalState['status']): AgentGoalState => ({
  objective: 'ship',
  status,
  tokenBudget: null,
  tokensUsed: 0,
  timeUsedSeconds: 0,
  createdAt: 0,
  updatedAt: 0,
})

describe('Codex turn reducer', () => {
  it('adopts the first native turn, ignores other turns and ends on a terminal status', () => {
    const started = reduceCodexTurn(
      { nativeTurnId: undefined, goal: undefined },
      'turn/started',
      {},
      'turn-1',
      turnContext,
    )
    expect(started.state.nativeTurnId).toBe('turn-1')
    expect(started.step).toEqual({
      _tag: 'Emit',
      events: [{ kind: 'turnStarted', nativeTurnId: 'turn-1' }],
      end: 'open',
    })

    expect(reduceCodexTurn(started.state, 'turn/completed', {}, 'turn-2', turnContext).step).toEqual({ _tag: 'Ignore' })

    const completed = reduceCodexTurn(
      started.state,
      'turn/completed',
      { threadId: 'thread', turn: { id: 'turn-1', status: 'completed' } },
      'turn-1',
      turnContext,
    )
    expect(completed.step).toMatchObject({ _tag: 'Emit', end: 'terminal' })
    const unknown = reduceCodexTurn(
      started.state,
      'turn/completed',
      { threadId: 'thread', turn: { id: 'turn-1', status: 'weird' } },
      'turn-1',
      turnContext,
    )
    expect(unknown.step).toMatchObject({ _tag: 'Emit', end: 'unrecognized-status' })
  })

  it('splits oversized tool output into chunks before the completion', () => {
    const output = 'x'.repeat(20000)
    const step = reduceCodexTurn(
      { nativeTurnId: 'turn-1', goal: undefined },
      'item/completed',
      {
        threadId: 'thread',
        turnId: 'turn-1',
        item: { id: 'tool', type: 'commandExecution', aggregatedOutput: output },
      },
      'turn-1',
      turnContext,
    ).step
    if (step._tag !== 'Emit') throw new Error('expected events')
    expect(step.events.map(event => event.kind)).toEqual(['toolUpdated', 'toolUpdated', 'toolUpdated', 'toolCompleted'])
    expect(step.events.at(-1)).not.toHaveProperty('output')
  })

  it('follows goal turns inside one run and settles the run from the goal', () => {
    const active = { nativeTurnId: undefined, goal: goal('active') }
    const started = reduceCodexTurn(active, 'turn/started', {}, 'goal-turn', turnContext)
    expect(started.step).toMatchObject({
      _tag: 'Emit',
      events: [{ kind: 'goalTurnStarted', nativeTurnId: 'goal-turn' }],
    })
    const ended = reduceCodexTurn(started.state, 'turn/interrupted', {}, 'goal-turn', turnContext)
    expect(ended.state.nativeTurnId).toBeUndefined()
    expect(ended.step).toMatchObject({ _tag: 'GoalTurnEnded', status: 'interrupted', nativeTurnId: 'goal-turn' })

    expect(codexGoalSettlement(goal('active'), 'completed', false, 't')).toBeUndefined()
    expect(codexGoalSettlement(goal('active'), 'completed', true, 't')).toEqual({
      kind: 'turnInterrupted',
      nativeTurnId: 't',
    })
    expect(codexGoalSettlement(goal('complete'), 'completed', false, 't')).toEqual({
      kind: 'turnCompleted',
      nativeTurnId: 't',
    })
    expect(codexGoalSettlement(goal('blocked'), 'completed', false, 't')).toMatchObject({ kind: 'turnFailed' })
  })
})

describe('Codex server request review', () => {
  const session = { nativeSessionId: 'thread', sessionId: 'session' as AgentSessionId }
  const run = { id: 'run' as AgentRunId, generation: 1, nativeTurnId: 'turn-1', failed: false }

  it('holds an approval for the active turn and builds its card', () => {
    const review = reviewCodexRequest({
      method: 'item/commandExecution/requestApproval',
      nativeId: 7,
      details: { threadId: 'thread', turnId: 'turn-1', command: 'npm test' },
      session,
      run,
      pendingCount: 0,
    })
    expect(review).toMatchObject({
      _tag: 'Pending',
      requestId: 'thread:7',
      pending: { nativeId: 7, runId: 'run', nativeTurnId: 'turn-1', method: 'item/commandExecution/requestApproval' },
      event: { kind: 'requestPending', request: { kind: 'approval', prompt: 'npm test', nativeRequestId: '7' } },
    })
  })

  it('refuses requests for another turn, unknown methods and a full request table', () => {
    const base = { nativeId: 1, session, run, pendingCount: 0 }
    const details = { threadId: 'thread', turnId: 'turn-1' }
    expect(
      reviewCodexRequest({
        ...base,
        method: 'item/fileChange/requestApproval',
        details: { ...details, turnId: 'turn-2' },
      }),
    ).toEqual({ _tag: 'Reject' })
    expect(reviewCodexRequest({ ...base, method: 'item/unknown', details })).toEqual({ _tag: 'Reject' })
    expect(
      reviewCodexRequest({ ...base, method: 'item/fileChange/requestApproval', details, pendingCount: 128 }),
    ).toEqual({ _tag: 'Reject' })
  })
})
