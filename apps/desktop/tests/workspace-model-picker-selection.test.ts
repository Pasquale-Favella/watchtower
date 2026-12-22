import type { WorkspaceConnectionInspection } from '@watchtower/shared/schemas/workspace-connections'
import { describe, expect, it } from '@watchtower/test-support/effect'

import {
  catalogView,
  connectionDetail,
  connectionStatus,
  effortFor,
  knownModels,
  type ModelChoice,
  modelDisplayName,
  withCallerInspection,
} from '@/renderer/features/workspace/model-picker/catalog.js'
import { modeForModelCommit, resolveAgentChoice } from '@/renderer/features/workspace/model-picker/selection.js'
import { type Remote, remoteLoading } from '@/renderer/platform/lib/remote.js'

const models: readonly ModelChoice[] = [
  {
    id: 'fast',
    label: 'Fast',
    modes: [
      { id: 'low', label: 'Low' },
      { id: 'high', label: 'High' },
    ],
  },
  { id: 'plain', label: 'Plain', modes: [] },
]

it('uses the catalog label for a selected model and falls back to its ID', () => {
  expect(modelDisplayName('fast', models)).toBe('Fast')
  expect(modelDisplayName('unknown', models)).toBe('unknown')
  expect(modelDisplayName(null, models)).toBe('Default model')
})

const capability = { support: 'supported' as const, restrictions: [], evidence: [] }

function inspection(
  models: WorkspaceConnectionInspection['capabilities']['models'],
  modes: WorkspaceConnectionInspection['capabilities']['modes'] = { state: 'unknown', items: [] },
  protocol: 'initialized' | 'not-established' = 'initialized',
): WorkspaceConnectionInspection {
  return {
    connectionId: 'codex-local',
    driverId: 'acp',
    protocol: { state: protocol },
    authentication: 'unknown',
    capabilities: {
      openSession: capability,
      loadSession: capability,
      submit: capability,
      interrupt: capability,
      steer: capability,
      respond: capability,
      reconcile: capability,
      models,
      modes,
    },
  }
}

const blank = { modelId: '', modeId: '' }

describe('resolveAgentChoice precedence', () => {
  it('prefers the Conversation own choice over the remembered one', () => {
    const resolved = resolveAgentChoice({
      conversation: { modelId: 'fast', modeId: '' },
      remembered: { modelId: 'plain', modeId: '' },
      models,
      connectionEffort: null,
    })
    expect(resolved).toEqual({ choice: { modelId: 'fast', modeId: '' }, source: 'conversation' })
  })

  it('uses the remembered choice for the connection when the Conversation has none', () => {
    const resolved = resolveAgentChoice({
      conversation: blank,
      remembered: { modelId: 'plain', modeId: '' },
      models,
      connectionEffort: null,
    })
    expect(resolved).toEqual({ choice: { modelId: 'plain', modeId: '' }, source: 'remembered' })
  })

  it('falls back to the agent default when neither source has a choice', () => {
    expect(resolveAgentChoice({ conversation: blank, remembered: undefined, models, connectionEffort: null })).toEqual({
      choice: blank,
      source: 'default',
    })
  })

  it('treats a remembered default as no choice, so the agent default applies', () => {
    const resolved = resolveAgentChoice({ conversation: blank, remembered: blank, models, connectionEffort: null })
    expect(resolved.source).toBe('default')
  })

  it('lets a Conversation effort count as its own choice even without a model', () => {
    const resolved = resolveAgentChoice({
      conversation: { modelId: '', modeId: 'high' },
      remembered: { modelId: 'plain', modeId: '' },
      models,
      connectionEffort: [{ id: 'high', label: 'High' }],
    })
    expect(resolved).toEqual({ choice: { modelId: '', modeId: 'high' }, source: 'conversation' })
  })
})

describe('resolveAgentChoice for a Conversation that made its choice', () => {
  it('keeps an agent default the Conversation runs on over the remembered choice', () => {
    const resolved = resolveAgentChoice({
      conversation: blank,
      choiceMade: true,
      remembered: { modelId: 'fast', modeId: 'high' },
      models,
      connectionEffort: null,
    })
    expect(resolved).toEqual({ choice: blank, source: 'conversation' })
  })

  it('keeps a model the Conversation ran with even when the catalog does not list it', () => {
    const input = {
      conversation: { modelId: 'fast-2026-11', modeId: 'high' },
      choiceMade: true,
      remembered: undefined,
      models,
      connectionEffort: null,
    }
    expect(resolveAgentChoice({ ...input, ranModelId: 'fast-2026-11' }).choice).toEqual(input.conversation)
    expect(resolveAgentChoice(input).choice).toEqual(blank)
  })
})

describe('resolveAgentChoice fallback and effort validity', () => {
  it('falls back silently to the agent default when the model is missing from a known catalog', () => {
    const resolved = resolveAgentChoice({
      conversation: { modelId: 'retired', modeId: 'high' },
      remembered: undefined,
      models,
      connectionEffort: null,
    })
    expect(resolved).toEqual({ choice: blank, source: 'default' })
  })

  it('keeps the chosen model while the catalog is unknown', () => {
    const resolved = resolveAgentChoice({
      conversation: { modelId: 'retired', modeId: '' },
      remembered: undefined,
      models: null,
      connectionEffort: null,
    })
    expect(resolved.choice).toEqual({ modelId: 'retired', modeId: '' })
  })

  it('keeps an effort while the model options are unknown', () => {
    const resolved = resolveAgentChoice({
      conversation: { modelId: 'fast', modeId: 'high' },
      remembered: undefined,
      models: null,
      connectionEffort: null,
    })
    expect(resolved.choice).toEqual({ modelId: 'fast', modeId: 'high' })
  })

  it('keeps an effort the selected model offers', () => {
    const resolved = resolveAgentChoice({
      conversation: { modelId: 'fast', modeId: 'high' },
      remembered: undefined,
      models,
      connectionEffort: null,
    })
    expect(resolved.choice).toEqual({ modelId: 'fast', modeId: 'high' })
  })

  it('drops an effort the new model does not offer and keeps the model', () => {
    const resolved = resolveAgentChoice({
      conversation: { modelId: 'fast', modeId: 'turbo' },
      remembered: undefined,
      models,
      connectionEffort: null,
    })
    expect(resolved.choice).toEqual({ modelId: 'fast', modeId: '' })
  })

  it('drops an effort when the model declares no effort choices', () => {
    const resolved = resolveAgentChoice({
      conversation: { modelId: 'plain', modeId: 'low' },
      remembered: undefined,
      models,
      connectionEffort: null,
    })
    expect(resolved.choice).toEqual({ modelId: 'plain', modeId: '' })
  })

  it('checks the effort of a default model against the connection-level choices', () => {
    const connectionEffort = [{ id: 'medium', label: 'Medium' }]
    const kept = resolveAgentChoice({
      conversation: { modelId: '', modeId: 'medium' },
      remembered: undefined,
      models,
      connectionEffort,
    })
    const dropped = resolveAgentChoice({
      conversation: { modelId: '', modeId: 'low' },
      remembered: undefined,
      models,
      connectionEffort,
    })
    expect(kept.choice).toEqual({ modelId: '', modeId: 'medium' })
    expect(dropped.choice).toEqual({ modelId: '', modeId: '' })
  })
})

describe('effortFor', () => {
  it('lists the model choices and offers none for a known model without them', () => {
    expect(effortFor({ models, connectionEffort: null, modelId: 'fast' })?.map(effort => effort.id)).toEqual([
      'low',
      'high',
    ])
    expect(effortFor({ models, connectionEffort: null, modelId: 'plain' })).toEqual([])
  })

  it('is unknown for an unknown model or an unknown catalog', () => {
    expect(effortFor({ models, connectionEffort: null, modelId: 'retired' })).toBeNull()
    expect(effortFor({ models: null, connectionEffort: null, modelId: 'fast' })).toBeNull()
    const connectionEffort = [{ id: 'max', label: 'Max' }]
    expect(effortFor({ models: [{ id: 'silent', label: 'Silent' }], connectionEffort, modelId: 'silent' })).toBeNull()
  })
})

describe('modeForModelCommit', () => {
  it('keeps the previewed mode when the selected model offers it', () => {
    expect(
      modeForModelCommit({
        previewIsActive: false,
        modelId: 'fast',
        modeId: 'high',
        models,
        connectionEffort: null,
      }),
    ).toBe('high')
  })

  it('clears the previewed mode when the selected model does not offer it', () => {
    expect(
      modeForModelCommit({
        previewIsActive: false,
        modelId: 'plain',
        modeId: 'high',
        models,
        connectionEffort: null,
      }),
    ).toBe('')
  })

  it('resets the mode when changing the active connection model', () => {
    expect(
      modeForModelCommit({
        previewIsActive: true,
        modelId: 'fast',
        modeId: 'high',
        models,
        connectionEffort: null,
      }),
    ).toBe('')
  })
})

describe('catalogView', () => {
  it('lists a connection-scoped catalog, including an empty one', () => {
    const view = catalogView({ inspection: ready(inspection({ state: 'connection-scoped', items: models })) })
    expect(view).toEqual({ kind: 'listed', models })
    expect(knownModels(view)).toEqual(models)
    expect(
      knownModels(catalogView({ inspection: ready(inspection({ state: 'connection-scoped', items: [] })) })),
    ).toEqual([])
  })

  it('shows only the observed models for a session-scoped or unknown catalog', () => {
    const observed = [{ id: 'live', label: 'Live' }]
    expect(catalogView({ inspection: ready(inspection({ state: 'unknown', items: [] })) })).toEqual({
      kind: 'session',
      models: [],
    })
    expect(knownModels(catalogView({ inspection: ready(inspection({ state: 'unknown', items: [] })) }))).toBeNull()
    expect(
      catalogView({ inspection: ready(inspection({ state: 'unknown', items: [] })), sessionModels: observed }),
    ).toEqual({ kind: 'session', models: observed })
  })

  it('uses the session models a parent merged into a session-scoped inspection', () => {
    const merged = inspection({ state: 'session-scoped', items: observedModels() })
    expect(catalogView({ inspection: ready(merged) })).toEqual({ kind: 'session', models: observedModels() })
  })

  it('is loading before any inspection and failed when inspection failed without a value', () => {
    expect(catalogView({ inspection: remoteLoading })).toEqual({ kind: 'loading' })
    expect(catalogView({ inspection: failed })).toEqual({ kind: 'failed' })
    expect(catalogView({ inspection: stale(inspection({ state: 'connection-scoped', items: models })) })).toEqual({
      kind: 'listed',
      models,
    })
    expect(knownModels({ kind: 'failed' })).toBeNull()
  })

  it('reports the rail status from the inspection state', () => {
    expect(connectionStatus({ inspection: remoteLoading, pending: true })).toBe('pending')
    expect(connectionStatus({ inspection: failed, pending: false })).toBe('error')
    expect(connectionStatus({ inspection: ready(inspection({ state: 'unknown', items: [] })), pending: false })).toBe(
      'ready',
    )
    expect(
      connectionStatus({
        inspection: ready(inspection({ state: 'unknown', items: [] }, undefined, 'not-established')),
        pending: false,
      }),
    ).toBe('warning')
    expect(connectionStatus({ inspection: remoteLoading, pending: false })).toBe('ready')
  })

  it('keeps the last facts after a failed refresh and says the refresh failed', () => {
    const reading = { inspection: stale(inspection({ state: 'unknown', items: [] })), pending: false }
    expect(connectionStatus(reading)).toBe('warning')
    expect(connectionDetail(reading)).toBe('Refresh failed: unreachable agent')
    expect(connectionDetail({ inspection: failed, pending: false })).toBe('Could not be checked. Try again.')
    expect(connectionDetail({ inspection: failed, pending: true })).toBe('Checking…')
  })
})

describe('withCallerInspection', () => {
  const own = inspection({ state: 'unknown', items: [] })
  const caller = inspection({ state: 'session-scoped', items: observedModels() })

  it('shows the caller facts with the own read refresh state', () => {
    expect(withCallerInspection(remoteLoading, caller)).toEqual({
      _tag: 'Ready',
      data: caller,
      refreshing: false,
      staleError: null,
    })
    expect(withCallerInspection({ _tag: 'Ready', data: own, refreshing: true, staleError: null }, caller)).toEqual({
      _tag: 'Ready',
      data: caller,
      refreshing: true,
      staleError: null,
    })
  })

  it('reads a failed own read as a failed refresh behind the caller facts', () => {
    expect(withCallerInspection(failed, caller)).toEqual({
      _tag: 'Ready',
      data: caller,
      refreshing: false,
      staleError: unreachable,
    })
  })

  it('keeps the own read when the caller has no facts', () => {
    expect(withCallerInspection(failed, null)).toBe(failed)
  })
})

const unreachable = { kind: 'failed', message: 'unreachable agent' } as const
const failed: Remote<WorkspaceConnectionInspection> = { _tag: 'Failed', error: unreachable }

function ready(value: WorkspaceConnectionInspection): Remote<WorkspaceConnectionInspection> {
  return { _tag: 'Ready', data: value, refreshing: false, staleError: null }
}

function stale(value: WorkspaceConnectionInspection): Remote<WorkspaceConnectionInspection> {
  return { _tag: 'Ready', data: value, refreshing: false, staleError: unreachable }
}

function observedModels(): readonly ModelChoice[] {
  return [{ id: 'observed', label: 'Observed' }]
}
