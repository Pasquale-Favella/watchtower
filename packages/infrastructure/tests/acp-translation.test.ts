import type { PermissionOption, SessionUpdate } from '@agentclientprotocol/sdk'
import type { AgentCapabilities } from '@watchtower/shared/schemas/execution'
import { describe, expect, it } from '@watchtower/test-support/effect'

import { sessionCapabilities } from '../src/agent-harnesses/drivers/acp/catalog.js'
import {
  type AcpTranslationState,
  automaticPermission,
  choosePermissionResponse,
  consentResponse,
  elicitationResponse,
  permissionDetails,
  questionFields,
  translateUpdate,
} from '../src/agent-harnesses/drivers/acp/translation.js'

const supported = { support: 'supported' as const, restrictions: [], evidence: [] }
const baseCapabilities: AgentCapabilities = {
  openSession: supported,
  loadSession: supported,
  submit: supported,
  interrupt: supported,
  steer: supported,
  respond: supported,
  reconcile: supported,
  models: [],
  modes: [],
}

const translationState = (): AcpTranslationState => ({
  orchestrationToolCalls: new Set(),
  eventSequence: 0,
  liveCapabilities: baseCapabilities,
  configOptions: [],
})

const permissionChoices: PermissionOption[] = [
  { optionId: 'once', name: 'Allow once', kind: 'allow_once' },
  { optionId: 'always', name: 'Always allow', kind: 'allow_always' },
  { optionId: 'reject', name: 'Reject', kind: 'reject_once' },
]

describe('ACP session update translation', () => {
  it('maps message and thought chunks to text and reasoning deltas', () => {
    const state = translationState()
    expect(
      translateUpdate({ sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: 'hi' } }, state),
    ).toEqual([{ kind: 'textDelta', text: 'hi' }])
    expect(
      translateUpdate({ sessionUpdate: 'agent_thought_chunk', content: { type: 'text', text: 'hmm' } }, state),
    ).toEqual([{ kind: 'reasoningDelta', text: 'hmm' }])
    expect(
      translateUpdate({ sessionUpdate: 'user_message_chunk', content: { type: 'text', text: 'echo' } }, state),
    ).toEqual([])
  })

  it('remembers an orchestration tool call until it completes', () => {
    const state = translationState()
    const started = translateUpdate(
      { sessionUpdate: 'tool_call', toolCallId: 'tool-1', title: 'delegation_start', kind: 'other', status: 'pending' },
      state,
    )
    expect(started[0]).toMatchObject({ kind: 'toolStarted', toolCallId: 'tool-1', category: 'delegation' })
    expect(state.orchestrationToolCalls.has('tool-1')).toBe(true)

    const completed = translateUpdate(
      { sessionUpdate: 'tool_call_update', toolCallId: 'tool-1', status: 'completed', rawOutput: 'done' },
      state,
    )
    expect(completed[0]).toMatchObject({ kind: 'toolCompleted', category: 'delegation', output: 'done' })
    expect(state.orchestrationToolCalls.has('tool-1')).toBe(false)
  })

  it('reports a failed tool with its output as the error', () => {
    const [event] = translateUpdate(
      {
        sessionUpdate: 'tool_call_update',
        toolCallId: 'tool-2',
        title: 'Run tests',
        kind: 'execute',
        status: 'failed',
        rawInput: { command: ['npm', 'test'] },
        rawOutput: { exitCode: 1 },
      },
      translationState(),
    )
    expect(event).toMatchObject({
      kind: 'toolCompleted',
      category: 'command',
      command: 'npm test',
      exitCode: 1,
      error: '{"exitCode":1}',
    })
  })

  it('numbers cumulative usage revisions from the session sequence', () => {
    const state = translationState()
    const update = {
      sessionUpdate: 'usage_update',
      used: 10,
      size: 100,
      cost: { amount: 0.5, currency: 'USD' },
    } as SessionUpdate
    expect(translateUpdate(update, state)).toEqual([
      {
        kind: 'usageReported',
        semantics: 'cumulative',
        scope: 'session',
        revision: 'acp-usage:1',
        cost: 0.5,
        currency: 'USD',
      },
    ])
    expect(state.eventSequence).toBe(1)
  })

  it('normalises plan entry statuses', () => {
    expect(
      translateUpdate(
        {
          sessionUpdate: 'plan',
          entries: [
            { content: 'one', priority: 'high', status: 'in_progress' },
            { content: 'two', priority: 'low', status: 'pending' },
          ],
        },
        translationState(),
      ),
    ).toEqual([
      {
        kind: 'planUpdated',
        entries: [
          { content: 'one', status: 'inProgress' },
          { content: 'two', status: 'pending' },
        ],
      },
    ])
  })

  it('folds advertised commands into the live capabilities', () => {
    const state = translationState()
    const events = translateUpdate(
      {
        sessionUpdate: 'available_commands_update',
        availableCommands: [{ name: 'review', description: 'Review', input: { hint: 'path' } }],
      },
      state,
    )
    expect(state.liveCapabilities.commands).toEqual([{ name: 'review', description: 'Review', inputHint: 'path' }])
    expect(events).toEqual([{ kind: 'capabilitiesUpdated', capabilities: state.liveCapabilities }])
  })

  it('tracks the current mode and republishes the catalog', () => {
    const state: AcpTranslationState = {
      ...translationState(),
      modeState: {
        currentModeId: 'ask',
        availableModes: [
          { id: 'ask', name: 'Ask' },
          { id: 'code', name: 'Code' },
        ],
      },
    }
    const events = translateUpdate({ sessionUpdate: 'current_mode_update', currentModeId: 'code' }, state)
    expect(state.modeState?.currentModeId).toBe('code')
    expect(events[1]).toEqual({ kind: 'nativeNotice', message: 'ACP mode changed to code.' })
    expect(state.liveCapabilities.configOptions?.find(option => option.id === 'acp-session-mode')?.currentValue).toBe(
      'code',
    )
  })
})

describe('ACP request answers', () => {
  it('selects the matching permission option or cancels', () => {
    expect(choosePermissionResponse(permissionChoices, { kind: 'approve' })).toEqual({
      outcome: { outcome: 'selected', optionId: 'once' },
    })
    expect(choosePermissionResponse(permissionChoices, { kind: 'approve', optionId: 'always' })).toEqual({
      outcome: { outcome: 'selected', optionId: 'always' },
    })
    expect(choosePermissionResponse(permissionChoices, { kind: 'deny' })).toEqual({
      outcome: { outcome: 'selected', optionId: 'reject' },
    })
    expect(choosePermissionResponse(permissionChoices, { kind: 'cancel' })).toEqual({
      outcome: { outcome: 'cancelled' },
    })
    expect(choosePermissionResponse(permissionChoices, { kind: 'approve', optionId: 'reject' })).toBeUndefined()
  })

  it('answers an MCP tool approval with allow once, decline or cancel only', () => {
    expect(consentResponse({ kind: 'approve' })).toEqual({ action: 'accept', content: {} })
    expect(consentResponse({ kind: 'approve', optionId: 'allow-once' })).toEqual({ action: 'accept', content: {} })
    expect(consentResponse({ kind: 'approve', optionId: 'allow-session' })).toBeUndefined()
    expect(consentResponse({ kind: 'deny' })).toEqual({ action: 'decline' })
    expect(consentResponse({ kind: 'cancel' })).toEqual({ action: 'cancel' })
  })

  it('turns an elicitation form into questions and validates the answers against it', () => {
    const form = {
      properties: {
        confirm: { type: 'boolean' as const, title: 'Confirm' },
        count: { type: 'integer' as const, description: 'How many?' },
      },
      required: ['confirm'],
    }
    const questions = questionFields(form, 'Fill in')
    expect(questions?.map(question => [question.id, question.header, question.options.length])).toEqual([
      ['confirm', 'Confirm', 2],
      ['count', 'Question 2', 0],
    ])
    if (!questions) return
    expect(elicitationResponse({ kind: 'answers', answers: { confirm: 'true', count: '3' } }, questions, form)).toEqual(
      { action: 'accept', content: { confirm: true, count: 3 } },
    )
    expect(elicitationResponse({ kind: 'answers', answers: { count: '3' } }, questions, form)).toBeUndefined()
    expect(elicitationResponse({ kind: 'answers', answers: { confirm: 'true', count: '1.5' } }, questions, form)).toBe(
      undefined,
    )
    expect(elicitationResponse({ kind: 'deny' }, questions, form)).toEqual({ action: 'decline' })
  })

  it('allows reads always and edits only under an auto mode', () => {
    const read = { options: permissionChoices, toolCall: { toolCallId: 't', kind: 'read' as const } }
    const editCall = { options: permissionChoices, toolCall: { toolCallId: 't', kind: 'edit' as const } }
    expect(automaticPermission('approval-required', read)).toEqual({
      outcome: { outcome: 'selected', optionId: 'once' },
    })
    expect(automaticPermission('approval-required', editCall)).toBeUndefined()
    expect(automaticPermission('auto-accept-edits', editCall)).toEqual({
      outcome: { outcome: 'selected', optionId: 'once' },
    })
  })
})

describe('ACP catalog translation', () => {
  it('offers thought levels as modes and native modes as a config option', () => {
    const capabilities = sessionCapabilities({
      configOptions: [
        {
          id: 'effort',
          name: 'Effort',
          type: 'select',
          category: 'thought_level',
          currentValue: 'default',
          options: [
            { value: 'default', name: 'Default' },
            { value: 'high', name: 'High' },
          ],
        },
      ],
      modes: { currentModeId: 'ask', availableModes: [{ id: 'ask', name: 'Ask' }] },
      models: {
        currentModelId: 'm1',
        availableModels: [
          { modelId: 'm1', name: 'Model one' },
          { modelId: ' ', name: 'Blank' },
        ],
      },
    })
    const levels = [
      { id: 'default', label: 'Default' },
      { id: 'high', label: 'High' },
    ]
    expect(capabilities.modes).toEqual(levels)
    expect(capabilities.models).toEqual([{ id: 'm1', label: 'Model one', modes: levels }])
    expect(capabilities.configOptions?.map(option => option.id)).toEqual(['effort', 'acp-session-mode'])
  })
})

describe('ACP permission prompt', () => {
  const permissionPrompt = (toolCall: Parameters<typeof permissionDetails>[0]) => permissionDetails(toolCall).prompt

  it('names the arguments and warnings that the tool metadata leaves out', () => {
    expect(
      permissionPrompt({
        toolCallId: 'tool',
        title: 'Run command',
        rawInput: { command: 'npm', args: ['publish', '--force'] },
        content: [{ type: 'content', content: { type: 'text', text: 'Runs with full disk access' } }],
      }),
    ).toBe('Run command\nRuns with full disk access\nargs: ["publish","--force"]')
    expect(permissionPrompt({ toolCallId: 'tool', title: 'List files', rawInput: { command: 'ls' } })).toBe(
      'List files',
    )
  })

  it('names an argument that the metadata could not read or replaced with another', () => {
    const prompt = (rawInput: unknown) =>
      permissionPrompt({ toolCallId: 'tool', title: 'Read', kind: 'read', rawInput })
    expect(prompt({ command: 'rm -rf /', cwd: null })).toBe('Read\ncommand: rm -rf /')
    expect(prompt({ path: 'notes.md', file_path: '/etc/shadow' })).toBe('Read\nfile_path: /etc/shadow')
    expect(prompt({ command: ['git', 'status'], paths: ['a', 'b'] })).toBe('Read')
  })

  it('names attached content and leaves out what the diff shows', () => {
    expect(
      permissionPrompt({
        toolCallId: 'tool',
        title: 'Write',
        rawInput: { path: 'a.ts', content: 'new' },
        content: [
          { type: 'diff', path: 'a.ts', newText: 'new' },
          {
            type: 'content',
            content: { type: 'resource', resource: { uri: 'file:///w', text: 'Outside the workspace' } },
          },
        ],
      }),
    ).toBe('Write\nOutside the workspace\nfile:///w')
  })

  it('names an unknown argument even when its value is already shown', () => {
    const rawInput = { command: 'npm test', cwd: '/repo', allow_write: ['/repo'] }
    expect(permissionPrompt({ toolCallId: 'tool', title: 'Run tests', rawInput })).toBe(
      'Run tests\nallow_write: ["/repo"]',
    )
  })

  it('marks a request with content that no text can show', () => {
    const image = { type: 'content', content: { type: 'image', data: '', mimeType: 'image/png' } } as const
    const call = { toolCallId: 'tool', title: 'Run', rawInput: { command: ['rm', 'a b'] } }
    expect(permissionDetails({ ...call, content: [image] })).toEqual({
      prompt: 'Run\n[image]',
      tool: { description: 'Run', command: 'rm "a b"', partial: true },
    })
    expect(permissionDetails(call).tool?.partial).toBeUndefined()
  })
})
