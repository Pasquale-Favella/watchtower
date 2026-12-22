import type { AgentRun } from '@watchtower/shared/schemas/execution'
import {
  agentRunIdSchema,
  conversationIdSchema,
  projectIdSchema,
  taskIdSchema,
  type WorkspaceCheckout,
  workspaceCheckoutIdSchema,
} from '@watchtower/shared/schemas/workspace'
import type {
  WorkspaceConnection,
  WorkspaceConnectionInspection,
} from '@watchtower/shared/schemas/workspace-connections'
import type {
  QueuedFollowUp,
  WorkspaceNativeAgentSession,
  WorkspaceRunContext,
} from '@watchtower/shared/schemas/workspace-store'
import { describe, expect, it } from 'vitest'

import {
  composerControls,
  type ComposerControlsInput,
  composerInspection,
  composerTarget,
  type ComposerTargetInput,
  promoteQueuedCommand,
  resolveComposerSubmit,
  startRunCommand,
} from '@/renderer/features/workspace/composer/composer-view.js'

// Fixtures carry only the fields the view model uses.
const fixture = <T>(value: unknown): T => value as T

const taskId = taskIdSchema.make('task-1')
const projectId = projectIdSchema.make('project-1')
const conversationId = conversationIdSchema.make('conversation-1')
const mainCheckoutId = workspaceCheckoutIdSchema.make('checkout-main')
const scope = { taskId, conversationId }

const mainCheckout = fixture<WorkspaceCheckout>({ id: mainCheckoutId, kind: 'main', path: '/repo', archivedAt: null })
const project = (overrides: { isScratch?: boolean; kind?: string } = {}) =>
  fixture<ComposerTargetInput['project']>({
    project: { id: projectId, isScratch: overrides.isScratch ?? false },
    mainCheckout: { ...mainCheckout, kind: overrides.kind ?? 'main' },
    otherCheckouts: [],
  })

const connection = (connectionId: string, label = connectionId): WorkspaceConnection => ({
  connectionId,
  label,
  harnessKind: 'code-assistant',
  driverId: 'acp',
  provenance: 'path',
  availability: 'available',
  capabilities: 'unknown',
})

const supported = { support: 'supported', restrictions: [], evidence: [] } as const
const unknown = { support: 'unknown', restrictions: [], evidence: [] } as const
const inspection = (connectionId: string, steer: typeof supported | typeof unknown = unknown) =>
  fixture<WorkspaceConnectionInspection>({
    connectionId,
    driverId: 'acp',
    protocol: { state: 'initialized' },
    authentication: 'unknown',
    capabilities: {
      openSession: supported,
      loadSession: supported,
      submit: supported,
      interrupt: supported,
      steer,
      respond: unknown,
      reconcile: unknown,
      models: { state: 'available', items: [{ id: 'model-a', label: 'Model A' }] },
      modes: { state: 'available', items: [] },
      promptContent: { images: true, files: true },
    },
  })

const run = (id: string, status: AgentRun['status'], extra: Partial<AgentRun> = {}): AgentRun => ({
  id: agentRunIdSchema.make(id),
  taskId,
  sessionId: null,
  attempt: 1,
  retryOfRunId: null,
  generation: 1,
  status,
  submittedAt: '2026-11-02T00:00:00Z',
  startedAt: null,
  finishedAt: null,
  nativeTurnId: null,
  failure: null,
  ...extra,
})
const runContext = (runId: string, connectionId: string, choice: Partial<WorkspaceRunContext> = {}) =>
  fixture<WorkspaceRunContext>({
    runId: agentRunIdSchema.make(runId),
    conversationId,
    checkoutId: mainCheckoutId,
    connectionId,
    driverId: 'acp',
    ...choice,
  })
const snapshot = (runs: readonly AgentRun[], contexts: readonly WorkspaceRunContext[]) =>
  fixture<ComposerTargetInput['snapshot']>({
    runs,
    runContexts: contexts,
    runCoverage: { truncated: false, returned: contexts.length },
  })
const session = (connectionId: string, nativeSessionId = 'native-1'): WorkspaceNativeAgentSession => ({
  id: `session-${nativeSessionId}` as WorkspaceNativeAgentSession['id'],
  taskId,
  conversationId,
  checkoutId: mainCheckoutId,
  connectionId,
  driverId: 'acp',
  nativeSessionId,
  generation: 1,
  status: 'active',
})
const sessions = (items: readonly WorkspaceNativeAgentSession[]) =>
  fixture<ComposerTargetInput['sessions']>({ items, truncated: false, nextAfterId: null })
const followUps = (items: readonly QueuedFollowUp[] = []) =>
  fixture<ComposerControlsInput['followUps']>({ items, truncated: false, nextAfterPosition: null })

function targetInput(overrides: Partial<ComposerTargetInput> = {}): ComposerTargetInput {
  return {
    projectId,
    conversationId,
    coach: false,
    allowInitialCheckoutChoice: false,
    project: project(),
    snapshot: snapshot([], []),
    sessions: sessions([]),
    connections: [connection('agent-a', 'Agent A'), connection('agent-b', 'Agent B')],
    preferences: null,
    createdCheckout: null,
    picked: { connectionId: 'agent-a', modelId: null, modeId: null },
    ...overrides,
  }
}

function controlsFor(
  target: ReturnType<typeof composerTarget>,
  overrides: Partial<ComposerControlsInput> = {},
): ReturnType<typeof composerControls> {
  const inspected =
    overrides.inspected === undefined
      ? composerInspection(inspection(target.connectionId), target)
      : overrides.inspected
  return composerControls({
    ...scope,
    coach: false,
    embedded: false,
    allowInitialCheckoutChoice: false,
    target,
    inspected,
    agentChoice: { modelId: 'model-a', modeId: '' },
    preferences: null,
    defaultAccessMode: 'approval-required',
    connections: [connection('agent-a', 'Agent A'), connection('agent-b', 'Agent B')],
    draft: 'Fix the bug',
    attachments: [],
    reviewComments: [],
    sessions: sessions([]),
    followUps: followUps(),
    branches: null,
    pendingRequests: null,
    runConnection: null,
    pendingStart: null,
    pendingStoreError: null,
    submissionPending: false,
    steerPending: false,
    initialCheckout: { mode: 'local', baseBranch: null, preparing: false },
    reads: [{ _tag: 'Ready', data: {}, refreshing: false, staleError: null }],
    ...overrides,
  })
}

function submitFor(
  draft: string,
  target: ReturnType<typeof composerTarget>,
  controls: ReturnType<typeof composerControls>,
): ReturnType<typeof resolveComposerSubmit> {
  return resolveComposerSubmit({
    draft,
    coach: false,
    embedded: false,
    attachmentCount: 0,
    reviewCommentCount: 0,
    target,
    controls,
    runConnection: null,
    pendingStart: false,
    pendingStoreError: null,
    submissionPending: false,
    followUpsError: null,
    queuedCount: 0,
    preparingCheckout: false,
  })
}

describe('composerTarget', () => {
  it('sends a new chat to the main checkout and the picked agent, and reads its branches', () => {
    const target = composerTarget(targetInput())
    expect(target.checkoutId).toBe(mainCheckoutId)
    expect(target.connectionId).toBe('agent-a')
    expect(target.resumeMode).toBe(false)
    expect(target.branchRequest).toEqual({ projectId, checkoutId: mainCheckoutId })
  })

  it('reads no branches for a plain folder or the coach chat', () => {
    expect(composerTarget(targetInput({ project: project({ kind: 'directory' }) })).branchRequest).toBeNull()
    expect(composerTarget(targetInput({ coach: true })).branchRequest).toBeNull()
  })

  it('ignores a remembered agent that is no longer detected', () => {
    const target = composerTarget(targetInput({ picked: { connectionId: 'gone', modelId: null, modeId: null } }))
    expect(target.connectionId).toBe('')
    expect(target.requestedConnectionId).toBe('gone')
  })

  it("continues the Conversation's session with its own agent", () => {
    const bound = session('agent-b')
    const target = composerTarget(
      targetInput({
        picked: { connectionId: '', modelId: null, modeId: null },
        snapshot: snapshot([run('run-1', 'completed', { sessionId: bound.id })], [runContext('run-1', 'agent-b')]),
        sessions: sessions([bound]),
      }),
    )
    expect(target.resumeMode).toBe(true)
    expect(target.connectionId).toBe('agent-b')
    expect(target.freshSessionRequested).toBe(false)
  })

  it('asks for a fresh session handed off from the old agent when another agent is picked', () => {
    const bound = session('agent-b')
    const target = composerTarget(
      targetInput({
        snapshot: snapshot([run('run-1', 'completed', { sessionId: bound.id })], [runContext('run-1', 'agent-b')]),
        sessions: sessions([bound]),
      }),
    )
    expect(target.handoffTarget).toEqual(bound)
    expect(target.freshSessionRequested).toBe(true)
    expect(target.resumeMode).toBe(false)
    expect(target.connectionId).toBe('agent-a')
  })
})

describe('the agent choice of a chat', () => {
  const nothingPicked = { connectionId: '', modelId: null, modeId: null }
  const ranWith = (choice: Partial<WorkspaceRunContext>, preferences: ComposerTargetInput['preferences'] = null) =>
    composerTarget(
      targetInput({
        picked: nothingPicked,
        preferences,
        snapshot: snapshot([run('run-1', 'completed')], [runContext('run-1', 'agent-a', choice)]),
      }),
    )

  it('takes the agent, model and effort of the newest Run when the user picked nothing', () => {
    expect(ranWith({ modelId: 'model-a', modeId: 'high', configValues: { agent: 'reviewer' } })).toMatchObject({
      connectionId: 'agent-a',
      chosenModelId: 'model-a',
      chosenModeId: 'high',
      chosenConfigValues: { agent: 'reviewer' },
      choiceMade: true,
      ranModelId: 'model-a',
    })
  })

  it('counts a Run on the agent default as a choice', () => {
    expect(ranWith({ modelId: null, modeId: null })).toMatchObject({
      chosenModelId: '',
      chosenModeId: '',
      choiceMade: true,
    })
    expect(composerTarget(targetInput()).choiceMade).toBe(false)
  })

  it("prefers the user's pick and does not mix in the effort of another model", () => {
    const picked = { modelId: 'model-b', updatedAt: 1 }
    expect(ranWith({ modelId: 'model-a', modeId: 'high', configValues: { effort: 'high' } }, picked)).toMatchObject({
      chosenModelId: 'model-b',
      chosenModeId: '',
      chosenConfigValues: {},
    })
  })

  it('does not vouch for the model of a Run that failed', () => {
    const target = composerTarget(
      targetInput({
        snapshot: snapshot([run('run-1', 'failed')], [runContext('run-1', 'agent-a', { modelId: 'typo' })]),
      }),
    )
    expect(target.ranModelId).toBe('')
  })

  it('shows and sends an effort an agent chose as the mode of a Run', () => {
    const target = ranWith({ modelId: 'model-a', modeId: 'high' })
    const inspected = inspection('agent-a')
    const controls = controlsFor(target, {
      inspected: {
        ...inspected,
        capabilities: {
          ...inspected.capabilities,
          configOptions: [
            {
              id: 'effort',
              label: 'Effort',
              category: 'thought_level',
              currentValue: 'medium',
              options: [
                { id: 'medium', label: 'Medium' },
                { id: 'high', label: 'High' },
              ],
            },
          ],
        },
      },
      agentChoice: { modelId: 'model-a', modeId: 'high' },
    })
    expect(controls.configValues).toEqual({ effort: 'high' })
    expect(controls.submittedConfigValues).toEqual({ effort: 'high' })
  })

  it('keeps config values it cannot check yet when a follow-up is queued before the inspection', () => {
    const target = ranWith({ modelId: 'model-a', configValues: { effort: 'high' } })
    expect(controlsFor(target, { inspected: null }).submittedConfigValues).toEqual({ effort: 'high' })
  })
})

describe('composerInspection', () => {
  it("puts the models its native session reported in place of the agent's catalog", () => {
    const observed = {
      ...session('agent-a'),
      capabilities: { models: [{ id: 'session-model', label: 'Session model' }], modes: [], commands: [] },
    }
    const inspected = composerInspection(inspection('agent-a'), {
      connectionId: 'agent-a',
      reportedModelId: '',
      observedSession: fixture<WorkspaceNativeAgentSession>(observed),
    })
    expect(inspected?.capabilities.models).toEqual({ state: 'session-scoped', items: observed.capabilities.models })
    expect(inspected?.capabilities.modes.state).toBe('available')
  })

  it('drops an inspection of another connection', () => {
    expect(
      composerInspection(inspection('agent-b'), {
        connectionId: 'agent-a',
        reportedModelId: '',
        observedSession: undefined,
      }),
    ).toBeNull()
  })

  it('offers a newly picked model its own effort levels, not those of the model the session ran', () => {
    const level = (id: string) => ({ id, label: id })
    const models = ['ran', 'picked', 'plain'].map(level)
    const catalog = inspection('agent-a')
    const withLevels = {
      ...catalog,
      capabilities: {
        ...catalog.capabilities,
        models: {
          state: 'connection-scoped' as const,
          items: models.map(model =>
            model.id === 'picked' ? { ...model, modes: ['none', 'high'].map(level) } : model,
          ),
        },
      },
    }
    const observedSession = fixture<WorkspaceNativeAgentSession>({
      ...session('agent-a'),
      capabilities: {
        models,
        modes: [],
        commands: [],
        configOptions: [
          {
            id: 'effort',
            label: 'Effort',
            category: 'thought_level',
            currentValue: 'max',
            options: ['high', 'max', 'default'].map(level),
          },
        ],
      },
    })
    const submitted = (modelId: string, effort: string) => {
      const target = {
        ...composerTarget(
          targetInput({ preferences: { modelId, modeId: '', configValues: { effort }, updatedAt: 1 } }),
        ),
        observedSession,
        reportedModelId: 'ran',
      }
      const inspected = composerInspection(withLevels, target)
      return controlsFor(target, { inspected, agentChoice: { modelId, modeId: '' } }).submittedConfigValues
    }
    expect(submitted('picked', 'high')).toEqual({ effort: 'high' })
    expect(submitted('picked', 'none')).toEqual({ effort: 'none' })
    expect(submitted('picked', 'max')).toEqual({})
    expect(submitted('plain', 'max')).toEqual({})
    expect(submitted('ran', 'max')).toEqual({ effort: 'max' })
  })
})

describe('composerControls', () => {
  it('enables Send once every read is ready and the agent can take the message', () => {
    const target = composerTarget(targetInput())
    expect(controlsFor(target).sendDisabled).toBe(false)
    const loading = controlsFor(target, { reads: [{ _tag: 'Loading' }] })
    expect(loading.sendDisabled).toBe(true)
    expect(loading.loadingMessage).toBe('Loading chat…')
    expect(
      controlsFor(target, {
        reads: [
          { _tag: 'Ready', data: {}, refreshing: false, staleError: { kind: 'failed', message: 'Snapshot failed' } },
        ],
      }).loadingMessage,
    ).toBe('Snapshot failed')
    expect(controlsFor(target, { draft: '  ' }).sendDisabled).toBe(true)
  })

  it('asks for an agent when none is selected', () => {
    const target = composerTarget(targetInput({ picked: { connectionId: '', modelId: null, modeId: null } }))
    const controls = controlsFor(target, { inspected: null })
    expect(controls.submissionHint).toBe('Choose an agent below to continue.')
    expect(controls.sendDisabled).toBe(true)
  })

  it('locks the agent to the running one and says what it waits for', () => {
    const active = run('run-1', 'awaitingInput', { nativeTurnId: 'turn-1' })
    const target = composerTarget(targetInput({ snapshot: snapshot([active], [runContext('run-1', 'agent-a')]) }))
    const controls = controlsFor(target, {
      runConnection: inspection('agent-a', supported),
      pendingRequests: fixture<ComposerControlsInput['pendingRequests']>({
        items: [{ runId: active.id, sequence: 1, request: { generation: 1, kind: 'approval' } }],
      }),
    })
    expect(controls.busy).toBe(true)
    expect(controls.lockedConnectionId).toBe('agent-a')
    expect(controls.awaiting).toBe('approval')
    expect(controls.steerAvailable).toBe(true)
    expect(controls.canStop).toBe(true)
    expect(controls.canSwitchConnection).toBe(false)
  })

  it('names the agents of a pending handoff', () => {
    const bound = session('agent-b')
    const target = composerTarget(
      targetInput({
        snapshot: snapshot([run('run-1', 'completed', { sessionId: bound.id })], [runContext('run-1', 'agent-b')]),
        sessions: sessions([bound]),
      }),
    )
    expect(controlsFor(target).freshSessionMessage).toMatch(/^Current agent: Agent B\. Next agent: Agent A · Model A\./)
  })
})

describe('resolveComposerSubmit', () => {
  it('starts a Run in the target checkout', () => {
    const target = composerTarget(targetInput())
    expect(submitFor('Fix the bug', target, controlsFor(target))).toEqual({
      kind: 'start',
      checkoutId: mainCheckoutId,
      prompt: 'Fix the bug',
    })
  })

  it('queues a follow-up while a Run is active', () => {
    const target = composerTarget(
      targetInput({ snapshot: snapshot([run('run-1', 'running')], [runContext('run-1', 'agent-a')]) }),
    )
    expect(submitFor('And the tests', target, controlsFor(target, { draft: 'And the tests' }))).toEqual({
      kind: 'enqueue',
      prompt: 'And the tests',
    })
  })

  it('opens the agent picker for /model, or says why it cannot', () => {
    const target = composerTarget(targetInput())
    expect(submitFor('/model fast', target, controlsFor(target))).toEqual({ kind: 'open-agent-picker', query: 'fast' })
    const unconfirmedQueue = controlsFor(target, { followUps: null })
    expect(submitFor('/model fast', target, unconfirmedQueue)).toEqual({
      kind: 'error',
      message: 'Wait until the complete follow-up queue is available before changing agents.',
    })
  })

  it('asks for a fresh session with /clear only when there is a session to leave', () => {
    const fresh = composerTarget(targetInput())
    expect(submitFor('/clear', fresh, controlsFor(fresh))).toEqual({
      kind: 'error',
      message: 'This Conversation already starts with a fresh agent session.',
    })
    const bound = session('agent-a', 'native-7')
    const resumed = composerTarget(
      targetInput({
        snapshot: snapshot([run('run-1', 'completed', { sessionId: bound.id })], [runContext('run-1', 'agent-a')]),
        sessions: sessions([bound]),
      }),
    )
    expect(submitFor('/clear', resumed, controlsFor(resumed))).toEqual({
      kind: 'fresh-session',
      nativeSessionId: 'native-7',
    })
  })

  it('reports an agent that is no longer available', () => {
    const target = composerTarget(targetInput({ picked: { connectionId: 'gone', modelId: null, modeId: null } }))
    expect(submitFor('Fix the bug', target, controlsFor(target, { inspected: null }))).toEqual({
      kind: 'error',
      message: 'The selected agent is no longer available. Choose another agent to continue.',
    })
  })
})

describe('composer commands', () => {
  it('starts a Run with the resolved agent and only the config values the model declares', () => {
    const target = composerTarget(targetInput())
    const controls = controlsFor(target)
    const command = startRunCommand({
      scope,
      commandId: 'command-1',
      checkoutId: mainCheckoutId,
      prompt: 'Fix the bug',
      attachments: [],
      connection: connection('agent-a'),
      controls,
      agentChoice: { modelId: 'model-a', modeId: '' },
    })
    expect(command).toMatchObject({
      commandId: 'command-1',
      checkoutId: mainCheckoutId,
      connectionId: 'agent-a',
      driverId: 'acp',
      modelId: 'model-a',
      modeId: null,
      generation: 1,
      nativeSessionId: null,
    })
    expect(command).not.toHaveProperty('configValues')
  })

  it('does not promote a queued follow-up whose session cannot be confirmed', () => {
    const target = composerTarget(targetInput())
    const item = fixture<QueuedFollowUp>({
      commandId: 'queued-1',
      prompt: 'Later',
      nativeSessionId: 'missing',
      held: true,
    })
    expect(
      promoteQueuedCommand(item, {
        scope,
        target,
        controls: controlsFor(target),
        agentChoice: { modelId: '', modeId: '' },
        commandId: 'promote-1',
      }),
    ).toBeNull()
  })

  it('resumes a held message with its own choice, or with the one the composer shows when it names none', () => {
    const target = composerTarget(targetInput())
    const promote = (item: Partial<QueuedFollowUp>) =>
      promoteQueuedCommand(fixture<QueuedFollowUp>({ commandId: 'queued-2', prompt: 'Later', held: true, ...item }), {
        scope,
        target,
        controls: controlsFor(target),
        agentChoice: { modelId: 'model-a', modeId: 'high' },
        commandId: 'promote-2',
      })
    expect(promote({})).toMatchObject({
      commandId: 'promote-2',
      checkoutId: mainCheckoutId,
      connectionId: 'agent-a',
      prompt: 'Later',
      modelId: 'model-a',
      modeId: 'high',
    })
    expect(promote({ modelId: null, modeId: null })).toMatchObject({ modelId: null, modeId: null })
  })
})
