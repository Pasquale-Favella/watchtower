import type { SDKMessage } from '@anthropic-ai/claude-agent-sdk'

import {
  boundedText,
  type ClaudeMessageContext,
  encodeToolInput,
  initialClaudeTranslationState,
  permissionResultFor,
  toolMetadata,
  toolOutputDetails,
  translateClaudeMessage,
} from '../src/infrastructure/agent-harnesses/drivers/claude/translation.js'
import type { AgentRunId } from '../src/shared/schemas/workspace.js'
import { describe, expect, it } from './support/effect.js'

describe('Claude tool translation', () => {
  it('classifies SDK tools and keeps their command and paths', () => {
    expect(toolMetadata('Bash', { command: 'npm test', cwd: '/repo' })).toMatchObject({
      category: 'command',
      command: 'npm test',
      cwd: '/repo',
    })
    expect(toolMetadata('Read', { file_path: '/repo/a.ts' })).toMatchObject({ category: 'fileRead' })
    expect(toolMetadata('WebFetch', { url: 'https://example.invalid' })).toMatchObject({ category: 'web' })
  })

  it('reads the exit code and duration from a tool result', () => {
    expect(toolOutputDetails({ exit_code: 2, duration_ms: 40 }).metadata).toMatchObject({ exitCode: 2, durationMs: 40 })
    expect(toolOutputDetails('plain text')).toEqual({ metadata: {} })
  })

  it('bounds tool text by UTF-8 size and marks the cut', () => {
    expect(boundedText('short', 64)).toBe('short')
    const cut = boundedText('é'.repeat(400), 128)
    expect(cut.endsWith('… [truncated]')).toBe(true)
    expect(new TextEncoder().encode(cut).byteLength).toBeLessThanOrEqual(128)
  })

  it('encodes tool input as bounded JSON and skips what cannot be encoded', () => {
    expect(encodeToolInput({ a: 1 })).toBe('{"a":1}')
    const cyclic: Record<string, unknown> = {}
    cyclic.self = cyclic
    expect(encodeToolInput(cyclic)).toBeUndefined()
  })
})

const runA = 'run-a' as AgentRunId
const messageContext: ClaudeMessageContext = {
  nativeSessionId: 'native',
  usesOwnApiKey: false,
  runForUserMessage: uuid => (uuid === 'prompt-a' ? runA : undefined),
}
const sdk = (message: unknown) => message as SDKMessage

describe('Claude SDK message translation', () => {
  it('confirms acceptance from the echo, starts the turn once and streams text to the run', () => {
    const echo = translateClaudeMessage(
      initialClaudeTranslationState,
      sdk({
        type: 'stream_event',
        session_id: 'native',
        parent_tool_use_id: null,
        user_message_uuid: 'prompt-a',
        event: { type: 'content_block_delta', index: 0, delta: { type: 'text_delta', text: 'hi' } },
      }),
      messageContext,
    )
    expect(echo.outputs).toEqual([
      { _tag: 'Accepted', runId: runA, userMessageUuid: 'prompt-a' },
      { _tag: 'Emit', runId: runA, event: { kind: 'turnStarted' } },
      { _tag: 'Emit', runId: runA, event: { kind: 'textDelta', text: 'hi', itemId: 'run-a:0' } },
    ])
    expect(echo.state.currentRunId).toBe(runA)
    expect(initialClaudeTranslationState.currentRunId).toBeUndefined()

    const again = translateClaudeMessage(
      echo.state,
      sdk({
        type: 'stream_event',
        session_id: 'native',
        parent_tool_use_id: null,
        event: { type: 'content_block_delta', index: 0, delta: { type: 'text_delta', text: '!' } },
      }),
      messageContext,
    )
    expect(again.outputs.map(output => output._tag === 'Emit' && output.event.kind)).toEqual(['textDelta'])
  })

  it('tracks a tool from start to result and ends the turn with its usage', () => {
    const state = { ...initialClaudeTranslationState, currentRunId: runA, startedRunIds: new Set([runA]) }
    const started = translateClaudeMessage(
      state,
      sdk({
        type: 'assistant',
        session_id: 'native',
        parent_tool_use_id: null,
        message: { content: [{ type: 'tool_use', id: 'tool-1', name: 'Bash', input: { command: 'ls' } }] },
      }),
      messageContext,
    )
    expect(started.state.activeTools.get('tool-1')).toBe(runA)
    expect(started.outputs).toMatchObject([
      { _tag: 'Emit', runId: runA, event: { kind: 'toolStarted', toolCallId: 'tool-1', name: 'Bash', command: 'ls' } },
    ])

    const completed = translateClaudeMessage(
      started.state,
      sdk({
        type: 'user',
        session_id: 'native',
        parent_tool_use_id: null,
        message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: 'tool-1', content: 'a.ts' }] },
      }),
      messageContext,
    )
    expect(completed.state.activeTools.size).toBe(0)
    expect(completed.outputs).toMatchObject([
      { event: { kind: 'toolUpdated', toolCallId: 'tool-1', output: 'a.ts', append: false } },
      { event: { kind: 'toolCompleted', toolCallId: 'tool-1' } },
    ])
    // A successful tool carries no `error` key at all: a key set to undefined does not survive the worker protocol.
    expect(completed.outputs[1]).toStrictEqual({
      _tag: 'Emit',
      runId: runA,
      event: { kind: 'toolCompleted', toolCallId: 'tool-1' },
    })
    const failed = translateClaudeMessage(
      started.state,
      sdk({
        type: 'user',
        session_id: 'native',
        parent_tool_use_id: null,
        message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: 'tool-1', is_error: true }] },
      }),
      messageContext,
    )
    expect(failed.outputs).toEqual([
      {
        _tag: 'Emit',
        runId: runA,
        event: { kind: 'toolCompleted', toolCallId: 'tool-1', error: 'Tool execution failed.' },
      },
    ])

    const ended = translateClaudeMessage(
      completed.state,
      sdk({
        type: 'result',
        subtype: 'success',
        is_error: false,
        stop_reason: 'end_turn',
        session_id: 'native',
        usage: { input_tokens: 3, output_tokens: 5 },
      }),
      messageContext,
    )
    expect(ended.outputs).toEqual([
      {
        _tag: 'Emit',
        runId: runA,
        event: { kind: 'usageReported', semantics: 'final', scope: 'run', inputTokens: 3, outputTokens: 5 },
      },
      { _tag: 'Emit', runId: runA, event: { kind: 'turnCompleted' } },
      { _tag: 'TurnEnded', runId: runA },
    ])
    expect(ended.state.currentRunId).toBeUndefined()
    expect(ended.state.startedRunIds.has(runA)).toBe(false)
  })

  it('fails the session on another native session or a credential it did not pass', () => {
    expect(
      translateClaudeMessage(
        initialClaudeTranslationState,
        sdk({ type: 'system', subtype: 'init', session_id: 'other' }),
        messageContext,
      ).failure,
    ).toBe('session-mismatch')
    expect(
      translateClaudeMessage(
        initialClaudeTranslationState,
        sdk({ type: 'system', subtype: 'init', session_id: 'native', apiKeySource: 'user' }),
        { ...messageContext, usesOwnApiKey: true },
      ).failure,
    ).toBe('authentication-required')
    const elsewhere = translateClaudeMessage(
      initialClaudeTranslationState,
      sdk({ type: 'tool_progress', session_id: 'other', parent_tool_use_id: null, tool_use_id: 't' }),
      messageContext,
    )
    expect(elsewhere).toMatchObject({ failure: 'session-mismatch', outputs: [] })
  })
})

describe('Claude permission answers', () => {
  const request = { toolName: 'Bash', toolInput: { command: 'ls' }, toolUseID: 'tool-1' }

  it('maps approvals to the native grant scope and never widens an unknown option', () => {
    expect(permissionResultFor(request, { kind: 'approve', optionId: 'allow-once' })).toMatchObject({
      behavior: 'allow',
      decisionClassification: 'user_temporary',
    })
    expect(permissionResultFor(request, { kind: 'approve', optionId: 'allow-session' })).toMatchObject({
      behavior: 'allow',
      updatedPermissions: [{ type: 'addRules', rules: [{ toolName: 'Bash' }], destination: 'session' }],
    })
    expect(permissionResultFor(request, { kind: 'approve', optionId: 'other' })).toMatchObject({ behavior: 'deny' })
    expect(permissionResultFor(request, { kind: 'cancel' })).toMatchObject({ behavior: 'deny', interrupt: true })
  })

  it('answers questions with option labels and rejects answers that do not match', () => {
    const questions = {
      questions: [{ question: 'Which?', options: [{ label: 'A' }, { label: 'B' }], multiSelect: false }],
    }
    const ask = { toolName: 'AskUserQuestion', toolInput: questions, toolUseID: 'q', questions }
    expect(permissionResultFor(ask, { kind: 'answers', answers: { q0: 'q0-o1' } })).toEqual({
      behavior: 'allow',
      updatedInput: { questions: questions.questions, answers: { 'Which?': 'B' } },
    })
    expect(permissionResultFor(ask, { kind: 'answers', answers: { q1: 'x' } })).toMatchObject({ behavior: 'deny' })
  })
})
