import type { WorkspaceConnection } from '@watchtower/shared/schemas/workspace-connections'
import { describe, expect, it } from 'vitest'

import {
  agentPreference,
  type AgentSelection,
  scopedAgentChanges,
  withAgentChange,
} from '@/renderer/features/workspace/model-picker/agent-scope'

const connection = (connectionId: string) =>
  ({ connectionId, driverId: `driver-${connectionId}` }) as unknown as WorkspaceConnection
const connections = [connection('one'), connection('two')]
const current: AgentSelection = {
  driverId: 'driver-one',
  connectionId: 'one',
  modelId: 'model-a',
  modeId: 'plan',
  configValues: { effort: 'high' },
}

describe('withAgentChange', () => {
  it('starts an agent of another connection from its defaults', () => {
    expect(withAgentChange(current, { connectionId: 'two' }, connections)).toEqual({
      driverId: 'driver-two',
      connectionId: 'two',
      modelId: null,
      modeId: null,
    })
  })

  it('keeps the agent when the connection is not detected', () => {
    expect(withAgentChange(current, { connectionId: 'gone' }, connections)).toBe(current)
    expect(withAgentChange(null, { modelId: 'model-a' }, connections)).toBeNull()
  })

  it('changes only what was picked, and reads a blank id as the default', () => {
    expect(withAgentChange(current, { modelId: '' }, connections)).toEqual({ ...current, modelId: null })
    expect(agentPreference({ ...current, modelId: null })).toMatchObject({ modelId: '', modeId: 'plan' })
  })
})

describe('scopedAgentChanges', () => {
  const scope = (agent: AgentSelection) => {
    const held = { agent }
    const change = scopedAgentChanges({ update: next => (held.agent = next(held.agent) ?? held.agent) }, connections)
    return { held, change }
  }

  it("never carries one agent's options to the agent picked with the model", () => {
    const { held, change } = scope({ ...current, configValues: { 'session-mode': 'plan' } })
    change.connection('two')
    change.model('model-b')
    expect(held.agent).toMatchObject({ connectionId: 'two', modelId: 'model-b', configValues: {} })
    change.configValue('session-mode', 'ask')
    expect(held.agent.configValues).toEqual({ 'session-mode': 'ask' })
  })

  it('takes the connection on screen when no agent is saved yet', () => {
    let agent: AgentSelection | null = null
    const change = scopedAgentChanges({ update: next => (agent = next(agent)) }, connections, [], 'two')
    change.model('model-b')
    expect(agent).toMatchObject({ connectionId: 'two', modelId: 'model-b' })
  })

  it('keeps the options of the agent when only its model changes', () => {
    const { held, change } = scope({ ...current, configValues: { 'session-mode': 'plan' } })
    change.model('model-b')
    expect(held.agent.configValues).toEqual({ 'session-mode': 'plan' })
  })
})
