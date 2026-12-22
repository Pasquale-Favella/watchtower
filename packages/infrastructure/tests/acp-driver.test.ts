import { tmpdir } from 'node:os'

import {
  type Agent,
  AgentSideConnection,
  ndJsonStream,
  type PermissionOption,
  PROTOCOL_VERSION,
  RequestError,
  type SessionModelState,
  type SessionUpdate,
} from '@agentclientprotocol/sdk'
import { AgentDriver, DriverDisconnectedError } from '@watchtower/core/ports/agent-driver'
import { agentConfigOptionSchema } from '@watchtower/shared/schemas/execution'
import type { AgentRunId } from '@watchtower/shared/schemas/workspace'
import {
  agentRunIdSchema,
  agentSessionIdSchema,
  conversationIdSchema,
  projectIdSchema,
  taskIdSchema,
  workspaceCheckoutIdSchema,
} from '@watchtower/shared/schemas/workspace'
import { it as itEffect } from '@watchtower/test-support/effect'
import * as Effect from 'effect/Effect'
import * as Fiber from 'effect/Fiber'
import { ChildProcess, ChildProcessSpawner } from 'effect/process'
import * as Schema from 'effect/Schema'
import * as Stream from 'effect/Stream'
import { describe, expect, it } from 'vitest'

import { acpSpawnEnvironment, layerAcpAgentDriver, makeAcpDriver } from '../src/agent-harnesses/drivers/acp/driver.js'
import { automaticPermission } from '../src/agent-harnesses/drivers/acp/translation.js'
import type { JsonRpcTransport } from '../src/agent-harnesses/drivers/json-rpc.js'
import { ledgerInstructions } from '../src/agent-harnesses/ledger-instructions.js'
import { orchestratorGuidance } from '../src/agent-harnesses/orchestration-instructions.js'

type PromptMode = 'events' | 'permission' | 'question' | 'toolApproval' | 'cancel' | 'block' | 'overflow'

interface FakeAcpState {
  driver: ReturnType<typeof makeAcpDriver>
  readonly promptCalls: Array<{ readonly cwd: string; readonly prompt: string }>
  readonly newSessionCalls: number[]
  readonly sessionMcpServers: unknown[][]
  readonly loadedSessionIds: string[]
  readonly closeCalls: number[]
  readonly cancelCalls: number[]
  readonly permissionOutcomes: Array<{ readonly outcome: string; readonly optionId?: string }>
  readonly questionOutcomes: Array<unknown>
  permissionOptions?: PermissionOption[]
  /** Used by the 'toolApproval' mode; defaults to an orchestration tool. */
  toolApproval?: { readonly message: string; readonly tool: string }
  blockCancelWrite: boolean
  finishPrompt?: () => void
  onPrompt?: () => void
  mode: PromptMode
  allowLoad: boolean
  httpMcpSupported: boolean
  openCodeOptions?: boolean
  copilotOptions?: boolean
  modelDependentEffort?: boolean
  omitModeConfigOption?: boolean
  initializeMetadata?: unknown
  sessionError?: RequestError
  sessionModels?: SessionModelState
  catalogUpdates?: readonly SessionUpdate[]
  readonly configCalls: Array<{ readonly configId: string; readonly value: unknown }>
  updates?: readonly SessionUpdate[]
}

function makeFakeAcp(mode: PromptMode = 'events', allowLoad = false): FakeAcpState {
  const clientToAgent = new TransformStream<Uint8Array, Uint8Array>()
  const agentToClient = new TransformStream<Uint8Array, Uint8Array>()
  const clientWriter = clientToAgent.writable.getWriter()
  const state: FakeAcpState = {
    driver: undefined as unknown as ReturnType<typeof makeAcpDriver>,
    promptCalls: [],
    newSessionCalls: [],
    sessionMcpServers: [],
    loadedSessionIds: [],
    closeCalls: [],
    cancelCalls: [],
    permissionOutcomes: [],
    questionOutcomes: [],
    blockCancelWrite: false,
    mode,
    allowLoad,
    httpMcpSupported: false,
    configCalls: [],
  }
  let peer: AgentSideConnection | undefined
  let cancelPrompt: (() => void) | undefined
  const selectedModels = new Map<string, string>()
  const modelDependentOptions = (modelId: string) => [
    {
      type: 'select' as const,
      id: 'model',
      name: 'Model',
      category: 'model',
      currentValue: modelId,
      options: [
        { name: 'OpenAI/GPT', value: 'openai/gpt' },
        { name: 'Plain/Model', value: 'plain/model' },
      ],
    },
    ...(modelId === 'openai/gpt'
      ? [
          {
            type: 'select' as const,
            id: 'effort',
            name: 'Effort',
            category: 'thought_level',
            currentValue: 'medium',
            options: [
              { name: 'Low', value: 'low' },
              { name: 'High', value: 'high' },
            ],
          },
        ]
      : []),
    {
      type: 'select' as const,
      id: 'mode',
      name: 'Mode',
      category: 'mode',
      currentValue: 'build',
      options: [
        { name: 'Build', value: 'build' },
        { name: 'Plan', value: 'plan' },
      ],
    },
  ]

  const agent: Agent = {
    authenticate: async () => ({}),
    initialize: async () => ({
      protocolVersion: PROTOCOL_VERSION,
      agentCapabilities: {
        loadSession: state.allowLoad,
        ...(state.httpMcpSupported ? { mcpCapabilities: { http: true } } : {}),
      },
      agentInfo: { name: 'fixture', version: '1' },
      ...(state.initializeMetadata !== undefined ? { _meta: state.initializeMetadata as never } : {}),
    }),
    newSession: async params => {
      if (state.sessionError) throw state.sessionError
      state.newSessionCalls.push(state.newSessionCalls.length + 1)
      state.sessionMcpServers.push(params.mcpServers)
      if (params.cwd !== 'C:/workspace/project' && params.cwd !== tmpdir()) throw new Error('wrong workspace path')
      const sessionId = `native-${state.newSessionCalls.length}`
      if (state.catalogUpdates) {
        for (const update of state.catalogUpdates) await peer?.sessionUpdate({ sessionId, update })
      }
      if (state.modelDependentEffort) return { sessionId, configOptions: modelDependentOptions('plain/model') }
      return {
        sessionId,
        configOptions: [
          ...(state.openCodeOptions
            ? [
                {
                  type: 'select' as const,
                  id: 'model',
                  name: 'Model',
                  category: 'model',
                  currentValue: 'anthropic/sonnet',
                  options: [
                    { name: 'Anthropic/Sonnet', value: 'anthropic/sonnet' },
                    { name: 'OpenAI/GPT', value: 'openai/gpt' },
                  ],
                },
                {
                  type: 'select' as const,
                  id: 'effort',
                  name: 'Effort',
                  category: 'thought_level',
                  currentValue: 'medium',
                  options: [
                    { name: 'Low', value: 'low' },
                    { name: 'High', value: 'high' },
                  ],
                },
                {
                  type: 'select' as const,
                  id: 'agent',
                  name: 'Agent',
                  currentValue: 'default',
                  options: [
                    {
                      group: 'agents',
                      name: 'Profiles',
                      options: [
                        { name: 'Default', value: 'default', description: 'Use the default agent.' },
                        { name: 'Subagent', value: 'subagent', description: 'Delegate this work.' },
                      ],
                    },
                  ],
                },
              ]
            : []),
          ...(state.copilotOptions
            ? [
                {
                  type: 'select' as const,
                  id: 'model',
                  name: 'Model',
                  category: 'model',
                  currentValue: 'auto',
                  options: [
                    { name: 'Auto', value: 'auto' },
                    { name: 'Auto', value: 'auto' },
                    { name: 'Claude Sonnet 5.5', value: 'claude-sonnet-5.5' },
                  ],
                },
                {
                  type: 'select' as const,
                  id: 'agent',
                  name: 'Agent',
                  category: '_agent',
                  currentValue: '',
                  options: [
                    { name: 'Copilot', value: '', description: 'Default Copilot agent' },
                    { name: 'munaciello', value: 'munaciello' },
                  ],
                },
                {
                  type: 'select' as const,
                  id: 'allow_all',
                  name: 'Allow All',
                  category: 'permissions',
                  currentValue: 'off',
                  options: [
                    { name: 'On', value: 'on' },
                    { name: 'Off', value: 'off' },
                  ],
                },
              ]
            : []),
          ...(!state.omitModeConfigOption
            ? [
                {
                  type: 'select' as const,
                  id: 'mode',
                  name: 'Mode',
                  category: 'mode',
                  currentValue: 'code',
                  options: [
                    { name: 'Code', value: 'code' },
                    { name: 'Plan', value: 'plan' },
                  ],
                },
              ]
            : []),
        ],
        ...(state.sessionModels ? { models: state.sessionModels } : {}),
        ...(state.openCodeOptions
          ? {
              modes: {
                currentModeId: 'ask',
                availableModes: [
                  { id: 'ask', name: 'Ask' },
                  { id: 'code', name: 'Code' },
                ],
              },
              ...(!state.sessionModels
                ? {
                    models: {
                      currentModelId: 'anthropic/sonnet',
                      availableModels: [
                        { modelId: 'anthropic/sonnet', name: 'Anthropic/Sonnet' },
                        { modelId: 'openai/gpt', name: 'OpenAI/GPT' },
                      ],
                    },
                  }
                : {}),
            }
          : {}),
      }
    },
    setSessionConfigOption: async params => {
      state.configCalls.push({ configId: params.configId, value: params.value })
      if (!state.modelDependentEffort || params.configId !== 'model') return { configOptions: [] }
      selectedModels.set(params.sessionId, params.value)
      return { configOptions: modelDependentOptions(params.value) }
    },
    loadSession: async params => {
      state.loadedSessionIds.push(params.sessionId)
      state.sessionMcpServers.push(params.mcpServers)
      await peer?.sessionUpdate({
        sessionId: params.sessionId,
        update: { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: 'replayed history' } },
      })
      return state.copilotOptions
        ? {
            configOptions: [
              {
                type: 'select' as const,
                id: 'agent',
                name: 'Agent',
                category: '_agent',
                currentValue: 'munaciello',
                options: [
                  { name: 'Copilot', value: '', description: 'Default Copilot agent' },
                  { name: 'munaciello', value: 'munaciello' },
                ],
              },
            ],
          }
        : {}
    },
    prompt: async params => {
      state.promptCalls.push({ cwd: 'C:/workspace/project', prompt: JSON.stringify(params.prompt) })
      state.onPrompt?.()
      if (state.updates) {
        for (const update of state.updates) await peer?.sessionUpdate({ sessionId: params.sessionId, update })
        return { stopReason: 'end_turn' }
      }
      if (state.mode === 'events') {
        await peer?.sessionUpdate({
          sessionId: params.sessionId,
          update: { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: 'answer' } },
        })
        await peer?.sessionUpdate({
          sessionId: params.sessionId,
          update: { sessionUpdate: 'agent_thought_chunk', content: { type: 'text', text: 'reasoning' } },
        })
        await peer?.sessionUpdate({
          sessionId: params.sessionId,
          update: {
            sessionUpdate: 'tool_call',
            toolCallId: 'tool-1',
            title: 'Read file',
            kind: 'read',
            status: 'in_progress',
            rawInput: { path: 'README.md' },
            locations: [{ path: 'README.md' }],
          },
        })
        await peer?.sessionUpdate({
          sessionId: params.sessionId,
          update: { sessionUpdate: 'tool_call_update', toolCallId: 'tool-1', status: 'completed', rawOutput: 'source' },
        })
        return { stopReason: 'end_turn', usage: { inputTokens: 4, outputTokens: 3, totalTokens: 7 } }
      }
      if (state.mode === 'permission') {
        const options: PermissionOption[] = state.permissionOptions ?? [
          { optionId: 'allow-always', name: 'Always allow', kind: 'allow_always' },
          { optionId: 'allow-once', name: 'Allow once', kind: 'allow_once' },
          { optionId: 'reject-once', name: 'Reject once', kind: 'reject_once' },
        ]
        const response = await peer?.requestPermission({
          sessionId: params.sessionId,
          toolCall: { toolCallId: 'tool-2', title: 'Run command' },
          options,
        })
        if (response) {
          state.permissionOutcomes.push({
            outcome: response.outcome.outcome,
            ...(response.outcome.outcome === 'selected' ? { optionId: response.outcome.optionId } : {}),
          })
        }
        return { stopReason: response?.outcome.outcome === 'cancelled' ? 'cancelled' : 'end_turn' }
      }
      if (state.mode === 'toolApproval') {
        const response = await peer?.extMethod('elicitation/create', {
          mode: 'form',
          message:
            state.toolApproval?.message ??
            'Allow the watchtower-orchestrator MCP server to run tool "delegation_start"?',
          sessionId: params.sessionId,
          requestedSchema: { type: 'object', properties: {} },
          _meta: {
            codex_approval_kind: 'mcp_tool_call',
            tool_name: state.toolApproval?.tool ?? 'delegation_start',
            persist: ['session', 'always'],
          },
        })
        state.questionOutcomes.push(response)
        return { stopReason: 'end_turn' }
      }
      if (state.mode === 'question') {
        const response = await peer?.extMethod('elicitation/create', {
          mode: 'form',
          message: 'Choose a value',
          sessionId: params.sessionId,
          requestId: 'native-question-1',
          toolCallId: 'tool-question',
          requestedSchema: {
            type: 'object',
            required: ['choice'],
            properties: {
              choice: { type: 'string', title: 'Choice', description: 'Pick one', enum: ['alpha', 'beta'] },
            },
          },
        })
        state.questionOutcomes.push(response)
        return { stopReason: response?.action === 'cancel' ? 'cancelled' : 'end_turn' }
      }
      if (state.mode === 'overflow') {
        for (let index = 0; index < 140; index += 1) {
          if (state.closeCalls.length > 0 || state.cancelCalls.length > 0) break
          await peer?.sessionUpdate({
            sessionId: params.sessionId,
            update: { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: `chunk-${index}` } },
          })
        }
        return { stopReason: 'end_turn' }
      }
      await new Promise<void>(resolve => {
        if (state.mode === 'block') state.finishPrompt = resolve
        else cancelPrompt = resolve
      })
      return { stopReason: state.mode === 'block' ? 'end_turn' : 'cancelled' }
    },
    cancel: async () => {
      state.cancelCalls.push(state.cancelCalls.length + 1)
      if (state.mode !== 'block') cancelPrompt?.()
    },
  }

  const server = new AgentSideConnection(
    connection => {
      peer = connection
      return agent
    },
    ndJsonStream(agentToClient.writable, clientToAgent.readable),
  )
  void server

  const transport: JsonRpcTransport = {
    input: Stream.fromReadableStream({
      evaluate: () => agentToClient.readable,
      onError: error => new DriverDisconnectedError({ operation: 'connect' }),
    }),
    write: bytes =>
      Effect.tryPromise({
        try: () => {
          if (state.blockCancelWrite && new TextDecoder().decode(bytes).includes('session/cancel')) {
            return new Promise<void>(() => undefined)
          }
          return clientWriter.write(bytes)
        },
        catch: () => new DriverDisconnectedError({ operation: 'close' }),
      }),
    close: () =>
      Effect.sync(() => {
        state.closeCalls.push(state.closeCalls.length + 1)
        void clientWriter.close().catch(() => undefined)
      }),
  }
  state.driver = makeAcpDriver({
    clientVersion: 'test',
    transportFactory: () => Effect.succeed(transport),
  })
  return state
}

function runId(value: string): AgentRunId {
  return Schema.decodeUnknownSync(agentRunIdSchema)(value)
}

const context = {
  sessionId: Schema.decodeUnknownSync(agentSessionIdSchema)('managed-session'),
  projectId: Schema.decodeUnknownSync(projectIdSchema)('project-1'),
  taskId: Schema.decodeUnknownSync(taskIdSchema)('task-1'),
  conversationId: Schema.decodeUnknownSync(conversationIdSchema)('conversation-1'),
  checkoutId: Schema.decodeUnknownSync(workspaceCheckoutIdSchema)('checkout-1'),
  workspacePath: 'C:/workspace/project',
  generation: 3,
} as const

function collectUpdates(updates: readonly SessionUpdate[]) {
  const fake = makeFakeAcp()
  fake.updates = updates
  return Effect.runPromise(
    Effect.scoped(
      Effect.gen(function* () {
        const connection = yield* fake.driver.connect({ connectionId: 'acp-rich-events' })
        const session = yield* connection.openSession(context)
        const id = runId('run-rich-events')
        const submit = yield* Effect.forkScoped(
          session.submit({ runId: id, messages: [{ role: 'user', content: 'Inspect' }], attachmentIds: [] }),
        )
        const events = yield* Stream.runCollect(session.events(id))
        yield* Fiber.join(submit)
        return events
      }),
    ),
  )
}

describe('generic ACP driver', () => {
  it('persists session metadata updates without turning them into transport notices', async () => {
    const events = await collectUpdates([
      {
        sessionUpdate: 'session_info_update',
        title: 'Investigate startup',
        updatedAt: '2026-11-17T12:00:00Z',
        _meta: { branch: 'fix/startup' },
      },
    ])

    expect(events).toContainEqual({
      kind: 'sessionMetadataUpdated',
      title: 'Investigate startup',
      updatedAt: '2026-11-17T12:00:00Z',
      metadata: { branch: 'fix/startup' },
    })
    expect(events).not.toContainEqual({
      kind: 'nativeNotice',
      message: 'ACP reported updated session information.',
    })
  })

  it('keeps per-model reasoning efforts, including an explicitly empty effort list', async () => {
    const fake = makeFakeAcp()
    fake.openCodeOptions = true
    fake.sessionModels = {
      currentModelId: 'anthropic/sonnet',
      availableModels: [
        {
          modelId: 'anthropic/sonnet',
          name: 'Anthropic Sonnet',
          description: 'General coding model.',
          _meta: { reasoningEfforts: [{ id: 'low' }, { id: 'high', default: true }] },
        },
        { modelId: 'openai/gpt', name: 'OpenAI GPT', _meta: { reasoningEfforts: [] } },
      ],
    }

    const models = await Effect.runPromise(
      Effect.scoped(
        Effect.gen(function* () {
          const connection = yield* fake.driver.connect({ connectionId: 'acp-model-efforts' })
          const catalog = yield* connection.probeCatalog?.() ?? Effect.die(new Error('Missing ACP probe'))
          yield* connection.close(1000)
          return catalog.models
        }),
      ),
    )

    expect(models).toEqual([
      {
        id: 'anthropic/sonnet',
        label: 'Anthropic/Sonnet',
        description: 'General coding model.',
        modes: [
          { id: 'low', label: 'Low' },
          { id: 'high', label: 'High' },
        ],
      },
      { id: 'openai/gpt', label: 'OpenAI/GPT', modes: [] },
    ])
  })

  it('reads ACP model and mode state from initialize metadata when sessions omit it', async () => {
    const fake = makeFakeAcp()
    fake.omitModeConfigOption = true
    fake.initializeMetadata = {
      modelState: {
        currentModelId: 'opus',
        availableModels: [
          { modelId: 'opus', name: 'Opus', _meta: { reasoningEfforts: [{ id: 'high' }] } },
          { modelId: 'plain', name: 'Plain', _meta: { reasoningEfforts: [] } },
          { modelId: 'legacy', name: 'Legacy' },
        ],
      },
      modeState: {
        currentModeId: 'plan',
        availableModes: [
          { id: 'code', name: 'Code' },
          { id: 'plan', name: 'Plan' },
        ],
      },
    }

    const result = await Effect.runPromise(
      Effect.scoped(
        Effect.gen(function* () {
          const connection = yield* fake.driver.connect({ connectionId: 'acp-initialize-catalog' })
          const discovered = yield* connection.discover()
          const probed = yield* connection.probeCatalog?.() ?? Effect.die(new Error('Missing ACP probe'))
          yield* connection.close(1000)
          return { discovered, probed }
        }),
      ),
    )

    expect(result.discovered.models).toEqual([
      { id: 'opus', label: 'Opus', modes: [] },
      { id: 'plain', label: 'Plain', modes: [] },
      { id: 'legacy', label: 'Legacy' },
    ])
    expect(result.discovered.modes).toEqual([
      { id: 'code', label: 'Code' },
      { id: 'plan', label: 'Plan' },
    ])
    expect(result.probed.models).toEqual(result.discovered.models)
    expect(result.probed.modes).toEqual(result.discovered.modes)
  })

  itEffect.live('reports a sign-in only as far as the agent proves it', () =>
    Effect.gen(function* () {
      const signIn = (sessionNeedsAccount: boolean, sessionError?: RequestError) =>
        Effect.scoped(
          Effect.gen(function* () {
            const fake = makeFakeAcp()
            if (sessionError) fake.sessionError = sessionError
            const connection = yield* fake.driver.connect({
              connectionId: 'acp-sign-in',
              runtime: { args: [], scrubEnv: [], environment: {}, sessionNeedsAccount },
            })
            const probed = yield* Effect.result(connection.probeCatalog!())
            yield* connection.close(1000)
            return probed._tag === 'Success' ? probed.success.signIn?.status : probed._tag
          }),
        )
      expect(yield* signIn(true)).toBe('authenticated')
      expect(yield* signIn(false)).toBeUndefined()
      expect(yield* signIn(true, RequestError.authRequired())).toBe('unauthenticated')
      expect(yield* signIn(false, RequestError.authRequired())).toBe('unauthenticated')
      expect(yield* signIn(true, RequestError.internalError())).toBe('Failure')
    }),
  )

  it('discovers available ACP commands from a disposable workspace session', async () => {
    const fake = makeFakeAcp()
    fake.catalogUpdates = [
      {
        sessionUpdate: 'available_commands_update',
        availableCommands: [
          { name: 'review', description: 'Review the current changes' },
          { name: 'plan', description: 'Create a plan' },
        ],
      },
    ]

    const catalog = await Effect.runPromise(
      Effect.scoped(
        Effect.gen(function* () {
          const connection = yield* fake.driver.connect({ connectionId: 'acp-prompt-catalog' })
          if (!connection.discoverPromptCatalog)
            return yield* Effect.die(new Error('ACP must expose prompt catalog discovery'))
          const result = yield* connection.discoverPromptCatalog(context.workspacePath)
          yield* connection.close(1000)
          return result
        }),
      ),
    )

    expect(fake.newSessionCalls).toEqual([1])
    expect(catalog).toEqual({
      skills: [],
      skillsComplete: false,
      commands: [
        { name: 'review', description: 'Review the current changes' },
        { name: 'plan', description: 'Create a plan' },
      ],
    })
  })

  it('retains native plan content and all execution statuses', async () => {
    const events = await collectUpdates([
      {
        sessionUpdate: 'plan',
        entries: [
          { content: 'Inspect **the project**', priority: 'high', status: 'completed' },
          { content: 'Update the implementation', priority: 'medium', status: 'in_progress' },
          { content: 'Verify the result', priority: 'low', status: 'pending' },
        ],
      },
    ])
    expect(events).toContainEqual({
      kind: 'planUpdated',
      entries: [
        { content: 'Inspect **the project**', status: 'completed' },
        { content: 'Update the implementation', status: 'inProgress' },
        { content: 'Verify the result', status: 'pending' },
      ],
    })
  })

  it('preserves tool inputs, file locations, output replacements and execution metadata through completion', async () => {
    const events = await collectUpdates([
      {
        sessionUpdate: 'tool_call',
        toolCallId: 'shell',
        title: 'Run checks',
        kind: 'execute',
        status: 'in_progress',
        rawInput: { command: ['npm', 'test'], cwd: '/project' },
        locations: [{ path: '/project/package.json' }],
      },
      {
        sessionUpdate: 'tool_call_update',
        toolCallId: 'shell',
        title: 'Run focused checks',
        rawInput: { command: 'npm test -- --run' },
        content: [{ type: 'content', content: { type: 'text', text: 'Running checks' } }],
      },
      {
        sessionUpdate: 'tool_call_update',
        toolCallId: 'shell',
        status: 'completed',
        rawOutput: { stdout: 'All checks passed', exitCode: 0, durationMs: 42 },
      },
    ])
    expect(events).toContainEqual(
      expect.objectContaining({
        kind: 'toolStarted',
        toolCallId: 'shell',
        category: 'command',
        command: 'npm test',
        cwd: '/project',
        paths: ['/project/package.json'],
      }),
    )
    expect(events).toContainEqual(
      expect.objectContaining({
        kind: 'toolUpdated',
        name: 'Run focused checks',
        input: '{"command":"npm test -- --run"}',
        command: 'npm test -- --run',
        output: 'Running checks',
        append: false,
      }),
    )
    expect(events).toContainEqual(
      expect.objectContaining({
        kind: 'toolCompleted',
        output: '{"stdout":"All checks passed","exitCode":0,"durationMs":42}',
        exitCode: 0,
        durationMs: 42,
      }),
    )
    expect(events.some(event => event.kind === 'nativeNotice')).toBe(false)
  })

  it('classifies orchestrator tool calls by title as delegation and links the Delegation on completion', async () => {
    const events = await collectUpdates([
      {
        sessionUpdate: 'tool_call',
        toolCallId: 'orch',
        title: 'watchtower-orchestrator: delegation_start',
        kind: 'other',
        status: 'in_progress',
        rawInput: { task: 'Audit the parser' },
      },
      {
        sessionUpdate: 'tool_call_update',
        toolCallId: 'orch',
        status: 'completed',
        rawOutput: { content: [{ type: 'text', text: JSON.stringify({ id: 'dlg-1', childTaskId: 'task-child' }) }] },
      },
      { sessionUpdate: 'tool_call', toolCallId: 'read', title: 'Read file', kind: 'read', status: 'in_progress' },
    ])
    expect(events).toContainEqual(
      expect.objectContaining({ kind: 'toolStarted', toolCallId: 'orch', category: 'delegation' }),
    )
    expect(events).toContainEqual(
      expect.objectContaining({
        kind: 'toolCompleted',
        toolCallId: 'orch',
        orchestration: { delegationId: 'dlg-1', childTaskId: 'task-child' },
      }),
    )
    expect(events).not.toContainEqual(expect.objectContaining({ toolCallId: 'read', category: 'delegation' }))
  })

  it('retains completed diffs, text and inline images even when no progress update preceded completion', async () => {
    const image = 'iVBORw0KGgo='
    const events = await collectUpdates([
      {
        sessionUpdate: 'tool_call',
        toolCallId: 'edit',
        title: 'Update source',
        kind: 'edit',
        status: 'completed',
        rawInput: { path: 'src/main.ts' },
        content: [
          { type: 'content', content: { type: 'text', text: 'Updated the implementation' } },
          { type: 'diff', path: 'src/main.ts', oldText: 'before\n', newText: 'after\n' },
          { type: 'diff', path: 'src/new.ts', oldText: null, newText: 'created\n' },
          { type: 'content', content: { type: 'image', data: image, mimeType: 'image/png' } },
        ],
      },
    ])
    const completed = events.find(event => event.kind === 'toolCompleted')
    expect(completed).toMatchObject({
      name: 'Update source',
      category: 'fileWrite',
      input: '{"path":"src/main.ts"}',
      output: 'Updated the implementation',
      paths: ['src/main.ts', 'src/new.ts'],
      changes: [
        { path: 'src/main.ts', kind: 'update', diff: expect.stringContaining('-before\n+after') },
        { path: 'src/new.ts', kind: 'add', diff: expect.stringContaining('+created') },
      ],
    })
    expect(events).toContainEqual({
      kind: 'media',
      itemId: 'edit:image:3',
      mediaType: 'image/png',
      url: `data:image/png;base64,${image}`,
      alt: 'Update source',
    })
  })

  it('keeps failed tool output and deletion patches instead of reducing completion to its status', async () => {
    const events = await collectUpdates([
      {
        sessionUpdate: 'tool_call_update',
        toolCallId: 'remove',
        kind: 'delete',
        status: 'failed',
        title: 'Delete old file',
        rawOutput: 'Permission denied',
        content: [{ type: 'diff', path: 'old.ts', oldText: 'old\n', newText: '' }],
      },
    ])
    expect(events).toContainEqual(
      expect.objectContaining({
        kind: 'toolCompleted',
        name: 'Delete old file',
        category: 'fileWrite',
        output: 'Permission denied',
        error: 'Permission denied',
        changes: [{ path: 'old.ts', kind: 'delete', diff: expect.stringContaining('-old') }],
      }),
    )
  })

  it('bounds native output and diffs and rejects unsafe or oversized inline images', async () => {
    const events = await collectUpdates([
      {
        sessionUpdate: 'agent_message_chunk',
        content: { type: 'image', data: 'aGVsbG8=', mimeType: 'image/png', uri: 'javascript:alert(1)' },
      },
      { sessionUpdate: 'agent_message_chunk', content: { type: 'image', data: 'PHN2Zy8+', mimeType: 'image/svg+xml' } },
      {
        sessionUpdate: 'agent_message_chunk',
        content: { type: 'image', data: 'A'.repeat(524_292), mimeType: 'image/png' },
      },
      {
        sessionUpdate: 'tool_call_update',
        toolCallId: 'large',
        status: 'completed',
        rawOutput: 'x'.repeat(100_000),
        content: [{ type: 'diff', path: 'large.txt', oldText: 'x'.repeat(100_000), newText: 'y'.repeat(100_000) }],
      },
    ])
    const media = events.filter(event => event.kind === 'media')
    expect(media).toHaveLength(1)
    expect(media[0]).toMatchObject({ url: 'data:image/png;base64,aGVsbG8=' })
    const completed = events.find(event => event.kind === 'toolCompleted')
    expect(completed?.kind === 'toolCompleted' && completed.output?.length).toBe(65_536)
    expect(completed?.kind === 'toolCompleted' && completed.output).toContain('… [truncated]')
    expect(completed?.kind === 'toolCompleted' && completed.changes?.[0]?.diff?.length).toBeLessThanOrEqual(65_536)
  })

  it('marks every tool text truncation path in the final native snapshot', async () => {
    const events = await collectUpdates([
      { sessionUpdate: 'tool_call', toolCallId: 'input', title: 'Input', rawInput: { command: 'x'.repeat(100000) } },
      {
        sessionUpdate: 'tool_call_update',
        toolCallId: 'text',
        status: 'completed',
        content: [{ type: 'content', content: { type: 'text', text: 'y'.repeat(100000) } }],
      },
      {
        sessionUpdate: 'tool_call_update',
        toolCallId: 'combined',
        status: 'completed',
        rawOutput: 'raw'.repeat(20000),
        content: [{ type: 'content', content: { type: 'text', text: 'content'.repeat(2000) } }],
      },
      {
        sessionUpdate: 'tool_call_update',
        toolCallId: 'items',
        status: 'completed',
        content: Array.from({ length: 65 }, () => ({
          type: 'content' as const,
          content: { type: 'text' as const, text: 'item' },
        })),
      },
    ])
    expect(events.find(event => event.kind === 'toolStarted' && event.toolCallId === 'input')).toMatchObject({
      input: expect.stringContaining('… [truncated]'),
    })
    for (const id of ['text', 'combined', 'items']) {
      const event = events.find(event => event.kind === 'toolCompleted' && event.toolCallId === id)
      expect(event).toMatchObject({ output: expect.stringContaining('… [truncated]') })
      expect(event?.kind === 'toolCompleted' && event.output?.length).toBeLessThanOrEqual(65536)
    }
  })

  it('sets Electron Node mode only for bundled ACP entries and clears inherited mode for PATH tools', () => {
    const scrubbed = acpSpawnEnvironment(['OPENAI_API_KEY'])
    const bundled = acpSpawnEnvironment(['OPENAI_API_KEY'], 'electron')

    expect(scrubbed.OPENAI_API_KEY).toBeUndefined()
    expect(Object.hasOwn(scrubbed, 'ELECTRON_RUN_AS_NODE')).toBe(true)
    expect(scrubbed.ELECTRON_RUN_AS_NODE).toBeUndefined()
    expect(bundled.OPENAI_API_KEY).toBeUndefined()
    expect(bundled.ELECTRON_RUN_AS_NODE).toBe('1')
  })

  it('keeps the default secret policy when enabling Electron Node mode', () => {
    const env = acpSpawnEnvironment(undefined, 'electron')
    const secretNames = [
      'ANTHROPIC_API_KEY',
      'OPENAI_API_KEY',
      'GEMINI_API_KEY',
      'GOOGLE_API_KEY',
      'GITHUB_TOKEN',
      'GH_TOKEN',
      'XAI_API_KEY',
      'MOONSHOT_API_KEY',
      'DASHSCOPE_API_KEY',
      'QWEN_API_KEY',
      'PI_API_KEY',
    ]
    for (const name of secretNames) {
      expect(Object.hasOwn(env, name)).toBe(true)
      expect(env[name]).toBeUndefined()
    }
    expect(env.ELECTRON_RUN_AS_NODE).toBe('1')
  })

  it.each([undefined, 'C:/app/electron.exe'])(
    'rejects untrusted Electron Node mode before spawn with runtime %s',
    async runtimeExecutable => {
      const spawned: ChildProcess.Command[] = []
      const spawner = ChildProcessSpawner.make(command => {
        spawned.push(command)
        return Effect.die(new Error('Untrusted runtime must not spawn'))
      })
      await expect(
        Effect.runPromise(
          Effect.scoped(
            Effect.gen(function* () {
              const driver = yield* AgentDriver
              return yield* driver.connect({
                connectionId: 'untrusted',
                configuration: { command: 'arbitrary-binary', argsJson: '[]', nodeRuntime: 'electron' },
              })
            }).pipe(
              Effect.provide(layerAcpAgentDriver(runtimeExecutable ? { runtimeExecutable } : {})),
              Effect.provideService(ChildProcessSpawner.ChildProcessSpawner, spawner),
            ),
          ),
        ),
      ).rejects.toMatchObject({ _tag: 'InvalidDriverStateError', driver: 'acp' })
      expect(spawned).toEqual([])
    },
  )

  it('prepares the session environment in the connection scope and layers it over the runtime environment', async () => {
    const spawned: ChildProcess.Command[] = []
    const lifecycle: string[] = []
    const spawner = ChildProcessSpawner.make(command => {
      spawned.push(command)
      return Effect.die(new Error('Stop at the external process boundary'))
    })
    await Effect.runPromiseExit(
      Effect.scoped(
        Effect.gen(function* () {
          const driver = yield* AgentDriver
          return yield* driver.connect({
            connectionId: 'prepared',
            configuration: { command: 'C:/tools/agent.exe', argsJson: '[]' },
            runtime: {
              args: [],
              scrubEnv: [],
              environment: { SESSION_DIR: 'shared', KEEP: '1' },
              prepareEnvironment: Effect.acquireRelease(
                Effect.sync(() => {
                  lifecycle.push('acquire')
                  return { SESSION_DIR: 'private' }
                }),
                () => Effect.sync(() => lifecycle.push('release')),
              ),
            },
          })
        }).pipe(
          Effect.provide(layerAcpAgentDriver()),
          Effect.provideService(ChildProcessSpawner.ChildProcessSpawner, spawner),
        ),
      ),
    )
    const command = spawned[0]
    if (command?._tag !== 'StandardCommand') throw new Error('Expected standard spawn command')
    const key = (name: string) => (process.platform === 'win32' ? name.toUpperCase() : name)
    expect(command.options.env?.[key('SESSION_DIR')]).toBe('private')
    expect(command.options.env?.[key('KEEP')]).toBe('1')
    expect(lifecycle).toEqual(['acquire', 'release'])
  })

  it('spawns the trusted Electron runtime with ordered arguments and the default secret policy', async () => {
    const spawned: ChildProcess.Command[] = []
    const spawner = ChildProcessSpawner.make(command => {
      spawned.push(command)
      return Effect.die(new Error('Stop at the external process boundary'))
    })
    await Effect.runPromiseExit(
      Effect.scoped(
        Effect.gen(function* () {
          const driver = yield* AgentDriver
          return yield* driver.connect({
            connectionId: 'bundled',
            configuration: {
              command: 'C:/app/electron.exe',
              argsJson: '["C:/app/server.js","--stdio"]',
              nodeRuntime: 'electron',
            },
          })
        }).pipe(
          Effect.provide(layerAcpAgentDriver({ runtimeExecutable: 'C:/app/electron.exe' })),
          Effect.provideService(ChildProcessSpawner.ChildProcessSpawner, spawner),
        ),
      ),
    )

    expect(spawned).toHaveLength(1)
    const command = spawned[0]
    expect(command?._tag).toBe('StandardCommand')
    if (command?._tag !== 'StandardCommand') throw new Error('Expected standard spawn command')
    expect(command.command).toBe('C:/app/electron.exe')
    expect(command.args).toEqual(['C:/app/server.js', '--stdio'])
    expect(command.options.env).toEqual({
      ANTHROPIC_API_KEY: undefined,
      OPENAI_API_KEY: undefined,
      GEMINI_API_KEY: undefined,
      GOOGLE_API_KEY: undefined,
      GITHUB_TOKEN: undefined,
      GH_TOKEN: undefined,
      XAI_API_KEY: undefined,
      MOONSHOT_API_KEY: undefined,
      DASHSCOPE_API_KEY: undefined,
      QWEN_API_KEY: undefined,
      PI_API_KEY: undefined,
      ELECTRON_RUN_AS_NODE: '1',
    })
    expect(command.options.extendEnv).toBe(true)
  })

  it('applies independent session configuration while retaining native model and mode catalogs', async () => {
    const fake = makeFakeAcp()
    fake.openCodeOptions = true
    const capabilities = await Effect.runPromise(
      Effect.scoped(
        Effect.gen(function* () {
          const connection = yield* fake.driver.connect({ connectionId: 'acp-config-values' })
          const session = yield* connection.openSession({
            ...context,
            modelId: 'openai/gpt',
            modeId: 'code',
            configValues: { effort: 'high', mode: 'plan', agent: 'subagent' },
          })
          yield* connection.close(1000)
          return session.capabilities
        }),
      ),
    )

    expect(fake.configCalls).toEqual([
      { configId: 'model', value: 'openai/gpt' },
      { configId: 'effort', value: 'high' },
      { configId: 'mode', value: 'plan' },
      { configId: 'agent', value: 'subagent' },
    ])
    // This fixture answers without options, so its session still describes the first model.
    expect(capabilities.models).toEqual([
      {
        id: 'anthropic/sonnet',
        label: 'Anthropic/Sonnet',
        modes: [
          { id: 'low', label: 'Low' },
          { id: 'high', label: 'High' },
        ],
      },
      { id: 'openai/gpt', label: 'OpenAI/GPT' },
    ])
    expect(capabilities.modes).toEqual([
      { id: 'low', label: 'Low' },
      { id: 'high', label: 'High' },
    ])
    expect(capabilities.configOptions).toEqual([
      expect.objectContaining({ id: 'effort', currentValue: 'high' }),
      expect.objectContaining({
        id: 'agent',
        currentValue: 'subagent',
        options: [
          { id: 'default', label: 'Default', description: 'Use the default agent.' },
          { id: 'subagent', label: 'Subagent', description: 'Delegate this work.' },
        ],
      }),
      expect.objectContaining({ id: 'mode', currentValue: 'plan' }),
    ])
  })

  it('offers OpenCode thought levels as the effort and selects the model before the effort', async () => {
    const fake = makeFakeAcp()
    fake.openCodeOptions = true
    const probed = await Effect.runPromise(
      Effect.scoped(
        Effect.gen(function* () {
          const connection = yield* fake.driver.connect({ connectionId: 'acp-opencode' })
          if (!connection.probeCatalog) return yield* Effect.die(new Error('ACP must offer a catalog probe'))
          const catalog = yield* connection.probeCatalog()
          yield* connection.openSession({ ...context, modelId: 'openai/gpt', modeId: 'high' })
          return catalog
        }),
      ),
    )
    expect(probed.models.map(model => model.id)).toEqual(['anthropic/sonnet', 'openai/gpt'])
    expect(probed.modes).toEqual([
      { id: 'low', label: 'Low' },
      { id: 'high', label: 'High' },
    ])
    expect(fake.configCalls.slice(-2)).toEqual([
      { configId: 'model', value: 'openai/gpt' },
      { configId: 'effort', value: 'high' },
    ])
  })

  it('leaves the model default effort in place when the selected model does not offer the requested one', async () => {
    const openWith = async (modelId: string, effort: string) => {
      const fake = makeFakeAcp()
      fake.modelDependentEffort = true
      const configOptions = await Effect.runPromise(
        Effect.scoped(
          Effect.gen(function* () {
            const connection = yield* fake.driver.connect({ connectionId: 'acp-model-efforts' })
            const session = yield* connection.openSession({ ...context, modelId, configValues: { effort } })
            return session.capabilities.configOptions
          }),
        ),
      )
      return { calls: fake.configCalls, configOptions }
    }
    const unoffered = await openWith('openai/gpt', 'medium')
    expect(unoffered.calls).toEqual([{ configId: 'model', value: 'openai/gpt' }])
    expect(unoffered.configOptions).toContainEqual(expect.objectContaining({ id: 'effort', currentValue: 'medium' }))
    const effortless = await openWith('plain/model', 'high')
    expect(effortless.calls).toEqual([{ configId: 'model', value: 'plain/model' }])
    expect(effortless.configOptions?.some(option => option.id === 'effort')).toBe(false)
  })

  it('probes the model and mode catalogs with a disposable session that never occupies the connection', async () => {
    const fake = makeFakeAcp()
    const result = await Effect.runPromise(
      Effect.scoped(
        Effect.gen(function* () {
          const connection = yield* fake.driver.connect({ connectionId: 'acp-probe' })
          const passive = yield* connection.discover()
          if (!connection.probeCatalog) return yield* Effect.die(new Error('ACP must offer a catalog probe'))
          const probed = yield* connection.probeCatalog()
          const session = yield* connection.openSession(context)
          return { passive, probed, identity: session.identity }
        }),
      ),
    )
    expect(result.passive.modes).toEqual([])
    expect(result.probed.modes).toEqual([
      { id: 'code', label: 'Code' },
      { id: 'plan', label: 'Plan' },
    ])
    expect(result.identity.nativeSessionId).toBe('native-2')
    expect(fake.promptCalls).toHaveLength(0)
  })

  it('uses the official SDK lifecycle, streams events while prompt waits, and never treats unsupported inputs as text', async () => {
    const fake = makeFakeAcp()
    const result = await Effect.runPromise(
      Effect.scoped(
        Effect.gen(function* () {
          const connection = yield* fake.driver.connect({ connectionId: 'acp-connection' })
          const capabilities = yield* connection.discover()
          expect(capabilities.openSession.support).toBe('supported')
          expect(capabilities.loadSession.support).toBe('unsupported')
          expect(capabilities.steer.support).toBe('unsupported')
          const session = yield* connection.openSession(context)
          expect(session.identity).toEqual({ nativeSessionId: 'native-1', generation: 3 })
          expect(session.capabilities.modes).toEqual([
            { id: 'code', label: 'Code' },
            { id: 'plan', label: 'Plan' },
          ])

          const rejected = yield* session
            .submit({
              runId: runId('run-unsupported'),
              messages: [{ role: 'user', content: 'inspect the image' }],
              attachmentIds: ['image-1'],
            })
            .pipe(Effect.flip)
          expect(rejected._tag).toBe('UnsupportedAgentOperation')
          expect(fake.promptCalls).toHaveLength(0)

          const promptRunId = runId('run-streamed')
          const fiber = yield* Effect.forkScoped(
            session.submit({
              runId: promptRunId,
              messages: [{ role: 'user', content: 'read README' }],
              attachmentIds: [],
            }),
          )
          const events = yield* Stream.runCollect(session.events(promptRunId))
          const accepted = yield* Fiber.join(fiber)
          yield* connection.close(1000)
          return { events: Array.from(events), accepted }
        }),
      ),
    )

    expect(fake.promptCalls).toHaveLength(1)
    expect(fake.promptCalls[0]?.prompt).not.toContain('watchtower_instructions')
    expect(result.accepted).toEqual({ nativeSessionId: 'native-1', generation: 3 })
    expect(result.events.map(event => event.kind)).toEqual([
      'turnStarted',
      'textDelta',
      'reasoningDelta',
      'toolStarted',
      'toolCompleted',
      'usageReported',
      'turnCompleted',
    ])
  })

  it.each([
    { accessMode: 'auto' as const, asks: false },
    { accessMode: 'approval-required' as const, asks: true },
  ])(
    'answers an MCP tool approval for an orchestration tool in $accessMode (asks: $asks)',
    async ({ accessMode, asks }) => {
      const fake = makeFakeAcp('toolApproval')
      const seen = await Effect.runPromise(
        Effect.scoped(
          Effect.gen(function* () {
            const connection = yield* fake.driver.connect({ connectionId: 'acp-tool-approval' })
            const session = yield* connection.openSession({ ...context, accessMode })
            const promptRunId = runId('run-tool-approval')
            const fiber = yield* Effect.forkScoped(
              session.submit({
                runId: promptRunId,
                messages: [{ role: 'user', content: 'delegate' }],
                attachmentIds: [],
              }),
            )
            const kinds: string[] = []
            yield* Stream.runForEach(session.events(promptRunId), event => {
              kinds.push(event.kind)
              if (event.kind !== 'requestPending') return Effect.void
              expect(event.request).toMatchObject({ kind: 'approval', tool: { category: 'delegation' } })
              expect(event.request.options?.map(option => option.id)).toEqual(['allow-once', 'decline', 'cancel'])
              return session
                .respond(promptRunId, event.request.requestId, context.generation, { kind: 'approve' })
                .pipe(Effect.asVoid)
            })
            yield* Fiber.join(fiber)
            yield* connection.close(1000)
            return kinds
          }),
        ),
      )
      expect(seen.includes('requestPending')).toBe(asks)
      expect(fake.questionOutcomes).toEqual([{ action: 'accept', content: {} }])
    },
  )

  it.each([
    {
      message: 'Allow the watchtower-ledger MCP server to run tool "ledger_overview"?',
      tool: 'ledger_overview',
      asks: false,
    },
    { message: 'Allow the other MCP server to run tool "ledger_overview"?', tool: 'ledger_overview', asks: true },
    {
      message: 'Allow the watchtower-ledger MCP server to run tool "ledger_delete"?',
      tool: 'ledger_delete',
      asks: true,
    },
    {
      message: 'Allow the watchtower-ledger-evil MCP server to run tool "ledger_overview"?',
      tool: 'ledger_overview',
      asks: true,
    },
    {
      message: 'Allow the watchtower-ledger MCP server to run tool "ledger_overview"?',
      tool: 'ledger_overview',
      attached: false,
      asks: true,
    },
  ])(
    'answers an MCP tool approval for $tool in approval-required (asks: $asks)',
    async ({ message, tool, asks, ...rest }) => {
      const attached = (rest as { attached?: boolean }).attached ?? true
      const fake = makeFakeAcp('toolApproval')
      fake.toolApproval = { message, tool }
      const seen = await Effect.runPromise(
        Effect.scoped(
          Effect.gen(function* () {
            const connection = yield* fake.driver.connect({ connectionId: 'acp-ledger-approval' })
            const session = yield* connection.openSession({
              ...context,
              accessMode: 'approval-required',
              mcpEndpoints: attached
                ? [{ name: 'watchtower-ledger' as const, url: 'http://127.0.0.1:43125/mcp', token: 'ledger-token' }]
                : [],
            })
            const promptRunId = runId('run-ledger-approval')
            const fiber = yield* Effect.forkScoped(
              session.submit({ runId: promptRunId, messages: [{ role: 'user', content: 'usage' }], attachmentIds: [] }),
            )
            const kinds: string[] = []
            yield* Stream.runForEach(session.events(promptRunId), event => {
              kinds.push(event.kind)
              if (event.kind !== 'requestPending') return Effect.void
              expect(event.request).toMatchObject({ kind: 'approval', tool: { category: 'mcp' } })
              return session
                .respond(promptRunId, event.request.requestId, context.generation, { kind: 'approve' })
                .pipe(Effect.asVoid)
            })
            yield* Fiber.join(fiber)
            yield* connection.close(1000)
            return kinds
          }),
        ),
      )
      expect(seen.includes('requestPending')).toBe(asks)
      expect(fake.questionOutcomes).toEqual([{ action: 'accept', content: {} }])
    },
  )

  it('waits for a human permission decision and defaults to allow-once even when allow-always is first', async () => {
    const fake = makeFakeAcp('permission')
    const result = await Effect.runPromise(
      Effect.scoped(
        Effect.gen(function* () {
          const connection = yield* fake.driver.connect({ connectionId: 'acp-permissions' })
          const session = yield* connection.openSession(context)
          const promptRunId = runId('run-permission')
          const fiber = yield* Effect.forkScoped(
            session.submit({
              runId: promptRunId,
              messages: [{ role: 'user', content: 'run a command' }],
              attachmentIds: [],
            }),
          )
          const seen: string[] = []
          yield* Stream.runForEach(session.events(promptRunId), event => {
            seen.push(event.kind)
            if (event.kind !== 'requestPending') return Effect.void
            expect(event.request.options).toEqual([
              {
                id: 'allow-always',
                label: 'Always allow',
                scope: 'session',
                kind: 'allowAlways',
                decision: { kind: 'approve', optionId: 'allow-always' },
              },
              {
                id: 'allow-once',
                label: 'Allow once',
                scope: 'once',
                kind: 'allow',
                decision: { kind: 'approve', optionId: 'allow-once' },
              },
              {
                id: 'reject-once',
                label: 'Reject once',
                scope: 'once',
                kind: 'deny',
                decision: { kind: 'deny', optionId: 'reject-once' },
              },
            ])
            return session
              .respond(promptRunId, event.request.requestId, context.generation, { kind: 'approve' })
              .pipe(Effect.asVoid)
          })
          const accepted = yield* Fiber.join(fiber)
          const duplicate = yield* session
            .respond(promptRunId, 'acp-request-1', context.generation, {
              kind: 'approve',
              optionId: 'allow-once',
            })
            .pipe(Effect.flip)
          yield* connection.close(1000)
          return { seen, accepted, duplicate }
        }),
      ),
    )

    expect(result.seen).toContain('requestPending')
    expect(result.seen).toContain('requestResolved')
    expect(result.accepted.nativeSessionId).toBe('native-1')
    expect(fake.permissionOutcomes).toEqual([{ outcome: 'selected', optionId: 'allow-once' }])
    expect(result.duplicate._tag).toBe('InvalidDriverStateError')
  })

  it('resolves denial as cancelled when the agent offers no one-time rejection', async () => {
    const fake = makeFakeAcp('permission')
    fake.permissionOptions = [{ optionId: 'allow-once', name: 'Allow once', kind: 'allow_once' }]
    await Effect.runPromise(
      Effect.scoped(
        Effect.gen(function* () {
          const connection = yield* fake.driver.connect({ connectionId: 'acp-deny' })
          const session = yield* connection.openSession(context)
          const id = runId('run-deny')
          const submitting = yield* Effect.forkScoped(
            session.submit({ runId: id, messages: [{ role: 'user', content: 'inspect' }], attachmentIds: [] }),
          )
          yield* Stream.runForEach(session.events(id), event =>
            event.kind === 'requestPending'
              ? session.respond(id, event.request.requestId, context.generation, { kind: 'deny' }).pipe(Effect.asVoid)
              : Effect.void,
          )
          yield* Fiber.join(submitting)
        }),
      ),
    )
    expect(fake.permissionOutcomes).toEqual([{ outcome: 'cancelled' }])
  })

  it('force-closes the transport when a cancel write cannot finish before the close deadline', async () => {
    const fake = makeFakeAcp('block')
    await Effect.runPromise(
      Effect.scoped(
        Effect.gen(function* () {
          const connection = yield* fake.driver.connect({ connectionId: 'acp-stalled-close' })
          const session = yield* connection.openSession(context)
          const id = runId('run-stalled-close')
          const started = new Promise<void>(resolve => {
            fake.onPrompt = resolve
          })
          yield* Effect.forkScoped(
            session.submit({ runId: id, messages: [{ role: 'user', content: 'wait' }], attachmentIds: [] }),
          )
          yield* Effect.promise(() => started)
          fake.blockCancelWrite = true
          yield* connection.close(20).pipe(Effect.timeout('500 millis'))
          expect(fake.closeCalls).toHaveLength(1)
          fake.finishPrompt?.()
        }),
      ),
    )
  })

  it('cancels an active prompt without claiming confirmed termination and reports the native cancelled stop', async () => {
    const fake = makeFakeAcp('cancel')
    const result = await Effect.runPromise(
      Effect.scoped(
        Effect.gen(function* () {
          const connection = yield* fake.driver.connect({ connectionId: 'acp-cancel' })
          const session = yield* connection.openSession(context)
          const promptRunId = runId('run-cancel')
          const fiber = yield* Effect.forkScoped(
            session.submit({
              runId: promptRunId,
              messages: [{ role: 'user', content: 'wait until cancelled' }],
              attachmentIds: [],
            }),
          )
          const seen: string[] = []
          let interruptResult: unknown
          yield* Stream.runForEach(session.events(promptRunId), event => {
            seen.push(event.kind)
            if (event.kind !== 'turnStarted') return Effect.void
            return session.interrupt(promptRunId).pipe(
              Effect.tap(result =>
                Effect.sync(() => {
                  interruptResult = result
                }),
              ),
              Effect.asVoid,
            )
          })
          yield* Fiber.join(fiber)
          yield* connection.close(1000)
          return { seen, interruptResult }
        }),
      ),
    )
    expect(result.interruptResult).toEqual({ acknowledged: true, termination: 'unknown' })
    expect(result.seen).toEqual(['turnStarted', 'turnInterrupted'])
  })

  it('loads exact native identity and exposes replay-tagged history; unsupported load never creates a fresh session', async () => {
    const loadable = makeFakeAcp('events', true)
    const replay = await Effect.runPromise(
      Effect.scoped(
        Effect.gen(function* () {
          const connection = yield* loadable.driver.connect({ connectionId: 'acp-replay' })
          const session = yield* connection.loadSession(context, { nativeSessionId: 'native-existing', generation: 3 })
          const events = yield* Stream.runCollect(session.reconcile())
          yield* connection.close(1000)
          return Array.from(events)
        }),
      ),
    )
    expect(loadable.loadedSessionIds).toEqual(['native-existing'])
    expect(loadable.sessionMcpServers[0]).toEqual([])
    expect(loadable.newSessionCalls).toHaveLength(0)
    expect(replay).toMatchObject([
      { cursor: 'acp-replay:1', replay: true, event: { kind: 'textDelta', text: 'replayed history' } },
    ])

    const nonLoadable = makeFakeAcp('events', false)
    const unsupported = await Effect.runPromise(
      Effect.scoped(
        Effect.gen(function* () {
          const connection = yield* nonLoadable.driver.connect({ connectionId: 'acp-no-load' })
          const result = yield* connection
            .loadSession(context, { nativeSessionId: 'must-not-fallback', generation: 3 })
            .pipe(Effect.flip)
          yield* connection.close(1000)
          return result
        }),
      ),
    )
    expect(unsupported._tag).toBe('UnsupportedAgentOperation')
    expect(nonLoadable.loadedSessionIds).toHaveLength(0)
    expect(nonLoadable.newSessionCalls).toHaveLength(0)
  })

  it('injects the task browser HTTP MCP on fresh and resumed ACP sessions', async () => {
    const browserContext = {
      ...context,
      mcpEndpoints: [{ name: 'watchtower-browser' as const, url: 'http://127.0.0.1:43123/mcp', token: 'run-token' }],
    }
    const fresh = makeFakeAcp()
    fresh.httpMcpSupported = true
    await Effect.runPromise(
      Effect.scoped(
        Effect.gen(function* () {
          const connection = yield* fresh.driver.connect({ connectionId: 'acp-browser-fresh' })
          yield* connection.openSession(browserContext)
          yield* connection.close(1000)
        }),
      ),
    )
    expect(fresh.sessionMcpServers[0]).toEqual([
      {
        type: 'http',
        name: 'watchtower-browser' as const,
        url: 'http://127.0.0.1:43123/mcp',
        headers: [{ name: 'Authorization', value: 'Bearer run-token' }],
      },
    ])

    const resumed = makeFakeAcp('events', true)
    resumed.httpMcpSupported = true
    await Effect.runPromise(
      Effect.scoped(
        Effect.gen(function* () {
          const connection = yield* resumed.driver.connect({ connectionId: 'acp-browser-resume' })
          yield* connection.loadSession(browserContext, { nativeSessionId: 'native-existing', generation: 3 })
          yield* connection.close(1000)
        }),
      ),
    )
    expect(resumed.sessionMcpServers[0]).toEqual(fresh.sessionMcpServers[0])
  })

  it('keeps ACP sessions available when HTTP MCP is absent and reports unavailable browser tools', async () => {
    const fake = makeFakeAcp()
    const events = await Effect.runPromise(
      Effect.scoped(
        Effect.gen(function* () {
          const connection = yield* fake.driver.connect({ connectionId: 'acp-browser-unsupported' })
          const session = yield* connection.openSession({
            ...context,
            mcpEndpoints: [
              { name: 'watchtower-browser' as const, url: 'http://127.0.0.1:43123/mcp', token: 'run-token' },
            ],
          })
          const run = runId('run-browser-unsupported')
          const reading = yield* Effect.forkScoped(Stream.runCollect(session.events(run)))
          yield* session.submit({
            runId: run,
            messages: [{ role: 'user', content: 'Continue without browser tools.' }],
            attachmentIds: [],
          })
          const collected = yield* Fiber.join(reading)
          yield* connection.close(1000)
          return Array.from(collected)
        }),
      ),
    )
    expect(fake.sessionMcpServers[0]).toEqual([])
    expect(events).toContainEqual({
      kind: 'nativeNotice',
      message: 'Embedded browser tools are unavailable because this ACP agent did not advertise HTTP MCP support.',
    })
  })

  it('uses the scoped stdio browser proxy when ACP does not advertise HTTP MCP', async () => {
    const fake = makeFakeAcp()
    await Effect.runPromise(
      Effect.scoped(
        Effect.gen(function* () {
          const connection = yield* fake.driver.connect({ connectionId: 'acp-browser-stdio' })
          yield* connection.openSession({
            ...context,
            mcpEndpoints: [
              {
                name: 'watchtower-browser' as const,
                url: 'http://127.0.0.1:43123/mcp',
                token: 'run-token',
                stdio: {
                  command: 'electron.exe',
                  args: ['browser-mcp-proxy.js'],
                  env: [
                    { name: 'WATCHTOWER_BROWSER_MCP_URL', value: 'http://127.0.0.1:43123/mcp' },
                    { name: 'WATCHTOWER_BROWSER_MCP_TOKEN', value: 'run-token' },
                  ],
                },
              },
            ],
          })
          yield* connection.close(1000)
        }),
      ),
    )
    expect(fake.sessionMcpServers[0]).toEqual([
      {
        name: 'watchtower-browser' as const,
        command: 'electron.exe',
        args: ['browser-mcp-proxy.js'],
        env: [
          { name: 'WATCHTOWER_BROWSER_MCP_URL', value: 'http://127.0.0.1:43123/mcp' },
          { name: 'WATCHTOWER_BROWSER_MCP_TOKEN', value: 'run-token' },
        ],
      },
    ])
  })

  it('attaches the orchestrator endpoint over HTTP or its stdio bridge and reports delegation as supported', async () => {
    const endpoints = [
      { name: 'watchtower-browser' as const, url: 'http://127.0.0.1:43123/mcp', token: 'browser-token' },
      {
        name: 'watchtower-orchestrator' as const,
        url: 'http://127.0.0.1:43124/mcp',
        token: 'orchestrator-token',
        stdio: {
          command: 'electron.exe',
          args: ['orchestrator-mcp-proxy.js'],
          env: [{ name: 'WATCHTOWER_ORCHESTRATOR_MCP_URL', value: 'http://127.0.0.1:43124/mcp' }],
        },
      },
    ]
    const stdioFake = makeFakeAcp()
    const stdioSupport = await Effect.runPromise(
      Effect.scoped(
        Effect.gen(function* () {
          const connection = yield* stdioFake.driver.connect({ connectionId: 'acp-orchestrator-stdio' })
          const session = yield* connection.openSession({ ...context, mcpEndpoints: endpoints })
          yield* connection.close(1000)
          return session.capabilities.delegation?.support
        }),
      ),
    )
    // The browser endpoint has neither HTTP nor a stdio bridge here, so it is omitted; the orchestrator bridges over stdio.
    expect(stdioFake.sessionMcpServers[0]).toEqual([expect.objectContaining({ name: 'watchtower-orchestrator' })])
    expect(stdioFake.sessionMcpServers[0]?.[0]).toMatchObject({
      command: 'electron.exe',
      args: ['orchestrator-mcp-proxy.js'],
    })
    expect(stdioSupport).toBe('supported')

    const httpFake = makeFakeAcp()
    httpFake.httpMcpSupported = true
    await Effect.runPromise(
      Effect.scoped(
        Effect.gen(function* () {
          const connection = yield* httpFake.driver.connect({ connectionId: 'acp-orchestrator-http' })
          yield* connection.openSession({ ...context, mcpEndpoints: endpoints })
          yield* connection.close(1000)
        }),
      ),
    )
    expect(httpFake.sessionMcpServers[0]?.[1]).toEqual({
      type: 'http',
      name: 'watchtower-orchestrator',
      url: 'http://127.0.0.1:43124/mcp',
      headers: [{ name: 'Authorization', value: 'Bearer orchestrator-token' }],
    })
  })

  it('sends the orchestration block with the first prompt of each orchestrated session the connection opens', async () => {
    const endpoints = [
      {
        name: 'watchtower-orchestrator' as const,
        url: 'http://127.0.0.1:43124/mcp',
        token: 'orchestrator-token',
        stdio: { command: 'electron.exe', args: ['orchestrator-mcp-proxy.js'], env: [] },
      },
    ]
    const wrap = (request: string) =>
      '<watchtower_instructions>\n' +
      orchestratorGuidance('acp') +
      '\n</watchtower_instructions>\n\n<user_request>\n' +
      request +
      '\n</user_request>'
    const fresh = makeFakeAcp()
    await Effect.runPromise(
      Effect.scoped(
        Effect.gen(function* () {
          const connection = yield* fresh.driver.connect({ connectionId: 'acp-orchestrated-fresh' })
          const session = yield* connection.openSession({ ...context, mcpEndpoints: endpoints })
          for (const [index, content] of ['/compact', 'first request', 'second request'].entries()) {
            const turnRunId = runId('run-orchestrated-' + index)
            const submitting = yield* Effect.forkScoped(
              session.submit({ runId: turnRunId, messages: [{ role: 'user', content }], attachmentIds: [] }),
            )
            yield* Stream.runCollect(session.events(turnRunId))
            yield* Fiber.join(submitting)
          }
          yield* connection.close(1000)
        }),
      ),
    )
    expect(fresh.promptCalls.map(call => JSON.parse(call.prompt))).toEqual([
      [{ type: 'text', text: '/compact' }],
      [{ type: 'text', text: wrap('first request') }],
      [{ type: 'text', text: 'second request' }],
    ])

    const resumed = makeFakeAcp('events', true)
    await Effect.runPromise(
      Effect.scoped(
        Effect.gen(function* () {
          const connection = yield* resumed.driver.connect({ connectionId: 'acp-orchestrated-resume' })
          const session = yield* connection.loadSession(
            { ...context, mcpEndpoints: endpoints },
            { nativeSessionId: 'native-existing', generation: 3 },
          )
          const turnRunId = runId('run-orchestrated-resumed')
          const submitting = yield* Effect.forkScoped(
            session.submit({
              runId: turnRunId,
              messages: [{ role: 'user', content: 'resumed request' }],
              attachmentIds: [],
            }),
          )
          yield* Stream.runCollect(session.events(turnRunId))
          yield* Fiber.join(submitting)
          yield* connection.close(1000)
        }),
      ),
    )
    // A loaded session may predate the guidance, so it reads it once too.
    expect(resumed.promptCalls.map(call => JSON.parse(call.prompt))).toEqual([
      [{ type: 'text', text: wrap('resumed request') }],
    ])
  })

  it('sends the ledger block, then the orchestration block, with the first prompt of a session that has both attached', async () => {
    const stdio = { command: 'electron.exe', args: ['mcp-proxy.js'], env: [] }
    const orchestrator = {
      name: 'watchtower-orchestrator' as const,
      url: 'http://127.0.0.1:43124/mcp',
      token: 'orchestrator-token',
      stdio,
    }
    const ledger = {
      name: 'watchtower-ledger' as const,
      url: 'http://127.0.0.1:43125/mcp',
      token: 'ledger-token',
      stdio,
    }
    const endpoints = [orchestrator, ledger]
    const ledgerOnly = [ledger]
    const wrap = (instructions: string, request: string) =>
      '<watchtower_instructions>\n' +
      instructions +
      '\n</watchtower_instructions>\n\n<user_request>\n' +
      request +
      '\n</user_request>'
    const run = async (mcpEndpoints: ReadonlyArray<typeof orchestrator | typeof ledger>, id: string) => {
      const fake = makeFakeAcp()
      await Effect.runPromise(
        Effect.scoped(
          Effect.gen(function* () {
            const connection = yield* fake.driver.connect({ connectionId: id })
            const session = yield* connection.openSession({ ...context, mcpEndpoints })
            for (const [index, content] of ['/compact', 'first request', 'second request'].entries()) {
              const turnRunId = runId(id + '-' + index)
              const submitting = yield* Effect.forkScoped(
                session.submit({ runId: turnRunId, messages: [{ role: 'user', content }], attachmentIds: [] }),
              )
              yield* Stream.runCollect(session.events(turnRunId))
              yield* Fiber.join(submitting)
            }
            yield* connection.close(1000)
          }),
        ),
      )
      return fake.promptCalls.map(call => JSON.parse(call.prompt))
    }
    expect(await run(endpoints, 'acp-ledger-both')).toEqual([
      [{ type: 'text', text: '/compact' }],
      [
        {
          type: 'text',
          text: wrap(ledgerInstructions('acp') + '\n\n' + orchestratorGuidance('acp'), 'first request'),
        },
      ],
      [{ type: 'text', text: 'second request' }],
    ])
    expect(await run(ledgerOnly, 'acp-ledger-only')).toEqual([
      [{ type: 'text', text: '/compact' }],
      [{ type: 'text', text: wrap(ledgerInstructions('acp'), 'first request') }],
      [{ type: 'text', text: 'second request' }],
    ])
  })

  it('closes scoped transports once and uses typed unsupported steering', async () => {
    const fake = makeFakeAcp()
    const result = await Effect.runPromise(
      Effect.scoped(
        Effect.gen(function* () {
          const connection = yield* fake.driver.connect({ connectionId: 'acp-close' })
          const session = yield* connection.openSession(context)
          const steer = yield* session.steer(runId('run-no-steer'), undefined, 'do this now').pipe(Effect.flip)
          yield* connection.close(1000)
          return steer
        }),
      ),
    )
    expect(result._tag).toBe('UnsupportedAgentOperation')
    expect(fake.closeCalls).toHaveLength(1)
  })

  it('keeps the native prompt fenced after its submit fiber is interrupted', async () => {
    const fake = makeFakeAcp('block')
    const result = await Effect.runPromise(
      Effect.scoped(
        Effect.gen(function* () {
          const connection = yield* fake.driver.connect({ connectionId: 'acp-interrupted-submit' })
          const session = yield* connection.openSession(context)
          const promptRunId = runId('run-interrupted-submit')
          let observedPrompt!: () => void
          const promptStarted = new Promise<void>(resolve => {
            observedPrompt = resolve
          })
          fake.onPrompt = observedPrompt
          const submitFiber = yield* Effect.forkScoped(
            session.submit({
              runId: promptRunId,
              messages: [{ role: 'user', content: 'hold open' }],
              attachmentIds: [],
            }),
          )
          let observedStart!: () => void
          const started = new Promise<void>(resolve => {
            observedStart = resolve
          })
          const eventFiber = yield* Effect.forkScoped(
            Stream.runForEach(session.events(promptRunId), event =>
              Effect.sync(() => {
                if (event.kind === 'turnStarted') observedStart()
              }),
            ),
          )
          yield* Effect.promise(() => started)
          yield* Effect.promise(() => promptStarted)
          yield* Fiber.interrupt(submitFiber)
          const second = yield* session
            .submit({
              runId: runId('run-must-not-overlap'),
              messages: [{ role: 'user', content: 'second' }],
              attachmentIds: [],
            })
            .pipe(Effect.flip)
          const callsBeforeNativeSettled = fake.promptCalls.length
          fake.finishPrompt?.()
          yield* connection.close(1000)
          yield* Fiber.interrupt(eventFiber)
          return { second, callsBeforeNativeSettled }
        }),
      ),
    )
    expect(result.second._tag).toBe('InvalidDriverStateError')
    expect(result.callsBeforeNativeSettled).toBe(1)
    expect(fake.promptCalls).toHaveLength(1)
  })

  it('closes and poisons the connection when the event buffer overflows', async () => {
    const fake = makeFakeAcp('overflow')
    const result = await Effect.runPromise(
      Effect.scoped(
        Effect.gen(function* () {
          const connection = yield* fake.driver.connect({ connectionId: 'acp-overflow' })
          const session = yield* connection.openSession(context)
          const failed = yield* session
            .submit({
              runId: runId('run-overflow'),
              messages: [{ role: 'user', content: 'overflow' }],
              attachmentIds: [],
            })
            .pipe(Effect.flip)
          const next = yield* session
            .submit({
              runId: runId('run-after-overflow'),
              messages: [{ role: 'user', content: 'next' }],
              attachmentIds: [],
            })
            .pipe(Effect.flip)
          yield* connection.close(1000)
          return { failed, next }
        }),
      ),
    )
    expect(result.failed._tag).toBe('DriverDisconnectedError')
    expect(result.next._tag).toBe('DriverDisconnectedError')
    expect(fake.closeCalls).toHaveLength(1)
    expect(fake.cancelCalls.length).toBeGreaterThan(0)
  })

  it('bounds prepared channels for unknown run IDs', async () => {
    const fake = makeFakeAcp()
    const result = await Effect.runPromise(
      Effect.scoped(
        Effect.gen(function* () {
          const connection = yield* fake.driver.connect({ connectionId: 'acp-prepared-cap' })
          const session = yield* connection.openSession(context)
          const fibers = []
          for (let index = 0; index < 32; index += 1) {
            fibers.push(yield* Effect.forkScoped(Stream.runDrain(session.events(runId(`unknown-${index}`)))))
            yield* Effect.yieldNow
          }
          const overflow = yield* Stream.runDrain(session.events(runId('unknown-over-cap'))).pipe(Effect.flip)
          for (const fiber of fibers) yield* Fiber.interrupt(fiber)
          yield* connection.close(1000)
          return overflow
        }),
      ),
    )
    expect(result._tag).toBe('InvalidDriverStateError')
  })

  it('closes an opened native session when the requested catalog selection is invalid', async () => {
    const fake = makeFakeAcp()
    const invalidContext = { ...context, modelId: 'missing-model' }
    const result = await Effect.runPromise(
      Effect.scoped(
        Effect.gen(function* () {
          const connection = yield* fake.driver.connect({ connectionId: 'acp-invalid-model' })
          const failed = yield* connection.openSession(invalidContext).pipe(Effect.flip)
          const reopened = yield* connection.openSession(context).pipe(Effect.flip)
          return { failed, reopened }
        }),
      ),
    )
    expect(result.failed._tag).toBe('UnsupportedAgentOperation')
    expect(result.reopened._tag).toBe('DriverDisconnectedError')
    expect(fake.closeCalls).toHaveLength(1)
  })

  it('forwards a configured custom model to the native model option without listing it', async () => {
    const fake = makeFakeAcp()
    fake.openCodeOptions = true
    const custom = 'custom/local-model'
    await Effect.runPromise(
      Effect.scoped(
        Effect.gen(function* () {
          const connection = yield* fake.driver.connect({
            connectionId: 'acp-custom-model',
            runtime: { args: [], scrubEnv: [], environment: {}, customModelIds: [custom] },
          })
          if (!connection.probeCatalog) throw new Error('ACP must offer a catalog probe')
          const catalog = yield* connection.probeCatalog()
          expect(catalog.models.map(model => model.id)).not.toContain(custom)
          yield* connection.openSession({ ...context, modelId: custom })
        }),
      ),
    )
    expect(fake.configCalls).toContainEqual({ configId: 'model', value: custom })
  })

  it('declares every access mode, applied through the permission callback', () => {
    expect(makeFakeAcp().driver.accessModes).toEqual(['approval-required', 'auto-accept-edits', 'auto', 'full-access'])
  })

  it.each([
    { accessMode: 'approval-required' as const, kind: 'read', expected: 'allow-once' },
    { accessMode: 'approval-required' as const, kind: 'edit', expected: undefined },
    { accessMode: 'auto-accept-edits' as const, kind: 'edit', expected: 'allow-once' },
    { accessMode: 'auto-accept-edits' as const, kind: 'execute', expected: undefined },
    { accessMode: 'auto' as const, kind: 'edit', expected: 'allow-once' },
    { accessMode: 'auto' as const, kind: 'execute', expected: undefined },
    { accessMode: 'full-access' as const, kind: 'execute', expected: 'allow-once' },
    {
      accessMode: 'auto' as const,
      kind: 'other',
      title: 'watchtower-orchestrator_delegation_start',
      expected: 'allow-once',
    },
    {
      accessMode: 'auto-accept-edits' as const,
      kind: 'other',
      title: 'delegation_send (watchtower-orchestrator)',
      expected: 'allow-once',
    },
    {
      accessMode: 'approval-required' as const,
      kind: 'other',
      title: 'mcp__watchtower-orchestrator__delegation_status',
      expected: 'allow-once',
    },
    {
      accessMode: 'approval-required' as const,
      kind: 'other',
      title: 'watchtower-orchestrator: delegation_start',
      expected: undefined,
    },
    { accessMode: 'auto' as const, kind: 'other', title: 'other_server_delegation_start', expected: undefined },
    { accessMode: 'approval-required' as const, kind: 'other', title: 'ledger_overview', expected: 'allow-once' },
    {
      accessMode: 'approval-required' as const,
      kind: 'other',
      title: 'watchtower-ledger: ledger_calls',
      expected: 'allow-once',
    },
    {
      accessMode: 'approval-required' as const,
      kind: 'other',
      title: 'mcp__watchtower-ledger__ledger_scope',
      expected: 'allow-once',
    },
    {
      accessMode: 'approval-required' as const,
      kind: 'other',
      title: 'ledger_scope (watchtower-ledger)',
      expected: 'allow-once',
    },
    { accessMode: 'approval-required' as const, kind: 'other', title: 'ledger_delete', expected: undefined },
    {
      accessMode: 'approval-required' as const,
      kind: 'other',
      title: 'other_server_ledger_scope',
      expected: undefined,
    },
    {
      accessMode: 'approval-required' as const,
      kind: 'other',
      title: 'watchtower-ledger-evil: ledger_calls',
      expected: undefined,
    },
    {
      accessMode: 'approval-required' as const,
      kind: 'other',
      title: 'mcp__watchtower-ledger-evil__ledger_calls',
      expected: undefined,
    },
    {
      accessMode: 'approval-required' as const,
      kind: 'other',
      title: 'ledger_calls',
      attachedLedger: false,
      expected: undefined,
    },
    {
      accessMode: 'approval-required' as const,
      kind: 'other',
      title: 'mcp__watchtower-ledger__ledger_scope',
      attachedLedger: false,
      expected: undefined,
    },
  ])(
    'answers a $kind $title request in $accessMode with $expected',
    ({ accessMode, kind, title, expected, ...rest }) => {
      const attachedLedger = (rest as { attachedLedger?: boolean }).attachedLedger ?? true
      const options: PermissionOption[] = [
        { optionId: 'allow-always', name: 'Always allow', kind: 'allow_always' },
        { optionId: 'allow-once', name: 'Allow once', kind: 'allow_once' },
        { optionId: 'reject-once', name: 'Reject once', kind: 'reject_once' },
      ]
      const answer = automaticPermission(
        accessMode,
        { options, toolCall: { toolCallId: 't', kind: kind as never, ...(title ? { title } : {}) } },
        attachedLedger ? [{ name: 'watchtower-ledger' }] : [],
      )
      expect(answer?.outcome).toEqual(expected ? { outcome: 'selected', optionId: expected } : undefined)
    },
  )

  it('asks instead of choosing a persistent approval for the user', () => {
    const options: PermissionOption[] = [{ optionId: 'allow-always', name: 'Always allow', kind: 'allow_always' }]
    expect(automaticPermission('full-access', { options, toolCall: { toolCallId: 't', kind: 'execute' } })).toBe(
      undefined,
    )
  })

  it('keeps Copilot catalog choices representable for the inspection contract', async () => {
    const fake = makeFakeAcp()
    fake.copilotOptions = true
    const catalog = await Effect.runPromise(
      Effect.scoped(
        Effect.gen(function* () {
          const connection = yield* fake.driver.connect({ connectionId: 'acp-copilot' })
          if (!connection.probeCatalog) return yield* Effect.die(new Error('ACP must offer a catalog probe'))
          const probed = yield* connection.probeCatalog()
          yield* connection.close(1000)
          return probed
        }),
      ),
    )

    // Copilot repeats its "auto" alias and uses an empty value for the default persona.
    expect(catalog.models).toEqual([
      { id: 'auto', label: 'Auto', modes: [] },
      { id: 'claude-sonnet-5.5', label: 'Claude Sonnet 5.5' },
    ])
    const options = catalog.configOptions ?? []
    const agent = options.find(option => option.id === 'agent')
    expect(agent).toMatchObject({
      currentValue: '',
      options: [
        { id: '', label: 'Copilot', description: 'Default Copilot agent' },
        { id: 'munaciello', label: 'munaciello' },
      ],
    })
    expect(options.find(option => option.id === 'allow_all')).toMatchObject({
      label: 'Allow All',
      category: 'permissions',
      currentValue: 'off',
    })
    // The inspection RPC encodes this catalog, so an unrepresentable choice would fail the whole read.
    expect(() => Schema.decodeUnknownSync(Schema.Array(agentConfigOptionSchema))(options)).not.toThrow()
  })

  it('reselects the Copilot default persona on a loaded session', async () => {
    const fake = makeFakeAcp('events', true)
    fake.copilotOptions = true
    const result = await Effect.runPromise(
      Effect.scoped(
        Effect.gen(function* () {
          const connection = yield* fake.driver.connect({ connectionId: 'acp-copilot-reset' })
          const session = yield* connection.loadSession(
            { ...context, configValues: { agent: '' } },
            { nativeSessionId: 'native-copilot', generation: 3 },
          )
          const capabilities = session.capabilities
          yield* connection.close(1000)
          return capabilities
        }),
      ),
    )

    expect(fake.loadedSessionIds).toEqual(['native-copilot'])
    expect(fake.newSessionCalls).toHaveLength(0)
    expect(fake.configCalls).toEqual([{ configId: 'agent', value: '' }])
    expect(result.configOptions?.find(option => option.id === 'agent')).toMatchObject({
      currentValue: '',
      options: [
        { id: '', label: 'Copilot' },
        { id: 'munaciello', label: 'munaciello' },
      ],
    })
  })

  it('discovers reasoning efforts per model when the agent publishes them only for the session model', async () => {
    const fake = makeFakeAcp()
    fake.modelDependentEffort = true
    const catalog = await Effect.runPromise(
      Effect.scoped(
        Effect.gen(function* () {
          const connection = yield* fake.driver.connect({ connectionId: 'acp-model-efforts' })
          if (!connection.probeCatalog) return yield* Effect.die(new Error('ACP must offer a catalog probe'))
          const probed = yield* connection.probeCatalog()
          yield* connection.close(1000)
          return probed
        }),
      ),
    )

    expect(catalog.models).toEqual([
      {
        id: 'openai/gpt',
        label: 'OpenAI/GPT',
        modes: [
          { id: 'low', label: 'Low' },
          { id: 'high', label: 'High' },
        ],
      },
      { id: 'plain/model', label: 'Plain/Model', modes: [] },
    ])
    expect(catalog.modes).toEqual([
      { id: 'build', label: 'Build' },
      { id: 'plan', label: 'Plan' },
    ])
    expect(fake.configCalls).toEqual([
      { configId: 'model', value: 'openai/gpt' },
      { configId: 'model', value: 'plain/model' },
    ])
    expect(fake.newSessionCalls).toHaveLength(1)
  })

  it('closes an opened native session when the requested mode is absent from the catalog', async () => {
    const fake = makeFakeAcp()
    const invalidContext = { ...context, modeId: 'missing-mode' }
    const result = await Effect.runPromise(
      Effect.scoped(
        Effect.gen(function* () {
          const connection = yield* fake.driver.connect({ connectionId: 'acp-invalid-mode' })
          const failed = yield* connection.openSession(invalidContext).pipe(Effect.flip)
          const reopened = yield* connection.openSession(context).pipe(Effect.flip)
          return { failed, reopened }
        }),
      ),
    )
    expect(result.failed._tag).toBe('UnsupportedAgentOperation')
    expect(result.reopened._tag).toBe('DriverDisconnectedError')
    expect(fake.closeCalls).toHaveLength(1)
  })
})
