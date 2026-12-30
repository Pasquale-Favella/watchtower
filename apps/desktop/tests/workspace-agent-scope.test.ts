import type { WorkspaceConnection } from '@watchtower/shared/schemas/workspace-connections'
import { describe, expect, it } from 'vitest'

import {
  agentPreference,
  type AgentSelection,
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
