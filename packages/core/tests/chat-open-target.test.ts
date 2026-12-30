import type { QueuedFollowUpHead } from '@watchtower/shared/schemas/workspace-store'
import { describe, expect, it } from 'vitest'

import { commandForQueuedHead, queuedHeadDisposition } from '../src/application/execution/queued-follow-up.js'
import {
  listValues,
  OPEN_TARGET_LISTED_MAX,
  type OpenTargetConnection,
  resolveOpenTargetProject,
  resolveOpenTargetRun,
} from '../src/domain/chats/open-target.js'

const projects = [
  { id: 'p-1', name: 'Project' },
  { id: 'p-2', name: 'Other project' },
  { id: 'p-scratch', name: 'internal', isScratch: true },
  { id: 'p-coach', name: 'Coach', isCoach: true },
  { id: 'p-director', name: 'Director', isDirector: true },
  { id: 'p-old', name: 'Old', archivedAt: '2026-01-01T00:00:00Z' },
]

const connections: ReadonlyArray<OpenTargetConnection> = [
  {
    id: 'connection-1',
    label: 'Codex',
    driverId: 'codex-app-server',
    models: [
      {
        id: 'model-a',
        label: 'Model A',
        modes: [
          { id: 'low', label: 'Low' },
          { id: 'high', label: 'High' },
        ],
      },
      { id: 'model-b', label: 'Model B', modes: [] },
      { id: 'model-c', label: 'Model C' },
    ],
  },
  { id: 'connection-2', label: 'Claude', driverId: 'claude-agent-sdk' },
]
const opener = { connectionId: 'connection-1', driverId: 'codex-app-server', modelId: 'model-a', modeId: 'high' }

describe('the project of an opened chat', () => {
  it("defaults to the opener's project", () => {
    expect(resolveOpenTargetProject({ projects, openerProjectId: 'p-1' })).toMatchObject({
      outcome: 'resolved',
      project: { id: 'p-1' },
      sameAsOpener: true,
    })
  })

  it('finds a project by id or by name, ignoring case, and the scratch project as "No project"', () => {
    expect(resolveOpenTargetProject({ projects, openerProjectId: 'p-1', requested: 'p-2' })).toMatchObject({
      outcome: 'resolved',
      project: { id: 'p-2' },
      sameAsOpener: false,
    })
    expect(resolveOpenTargetProject({ projects, openerProjectId: 'p-1', requested: ' other PROJECT ' })).toMatchObject({
      project: { id: 'p-2' },
    })
    expect(resolveOpenTargetProject({ projects, openerProjectId: 'p-1', requested: 'no project' })).toMatchObject({
      project: { id: 'p-scratch' },
    })
  })

  it('refuses an unknown, archived, Coach or ambiguous project and lists the valid ones', () => {
    const missing = resolveOpenTargetProject({ projects, openerProjectId: 'p-1', requested: 'Nowhere' })
    expect(missing).toEqual({
      outcome: 'refused',
      code: 'project-unavailable',
      message: 'No project "Nowhere". Valid projects: Project (p-1), Other project (p-2), No project (p-scratch).',
    })
    expect(resolveOpenTargetProject({ projects, openerProjectId: 'p-1', requested: 'p-coach' })).toMatchObject({
      outcome: 'refused',
      code: 'project-unavailable',
    })
    expect(resolveOpenTargetProject({ projects, openerProjectId: 'p-1', requested: 'Old' })).toMatchObject({
      outcome: 'refused',
      message: expect.stringContaining('is archived'),
    })
    const twins = [...projects, { id: 'p-3', name: 'project' }]
    expect(resolveOpenTargetProject({ projects: twins, openerProjectId: 'p-1', requested: 'Project' })).toMatchObject({
      outcome: 'refused',
      message: expect.stringContaining('Pass its id: p-1, p-3'),
    })
  })

  it("refuses when the opener's own project is gone and nothing is named", () => {
    expect(resolveOpenTargetProject({ projects, openerProjectId: 'p-old' })).toMatchObject({
      outcome: 'refused',
      code: 'project-unavailable',
    })
  })
})

describe('the connection, model and effort of an opened chat', () => {
  it("inherits the opener's connection, model and effort", () => {
    expect(resolveOpenTargetRun({ connections, opener })).toEqual({
      outcome: 'resolved',
      connectionId: 'connection-1',
      driverId: 'codex-app-server',
      modelId: 'model-a',
      modeId: 'high',
    })
  })

  it("inherits the opener's config values, where some agents keep the effort, only with its whole choice", () => {
    const acpOpener = { ...opener, modeId: null, configValues: { effort: 'high' } }
    expect(resolveOpenTargetRun({ connections, opener: acpOpener })).toMatchObject({ configValues: { effort: 'high' } })
    for (const requested of [{ effort: 'low' }, { model: 'model-b' }, { connection: 'claude' }])
      expect(resolveOpenTargetRun({ connections, opener: acpOpener, requested })).not.toMatchObject({
        configValues: expect.anything(),
      })
  })

  it('overrides each choice by id or label, and drops the effort when the model changes', () => {
    expect(resolveOpenTargetRun({ connections, opener, requested: { effort: 'LOW' } })).toMatchObject({
      modelId: 'model-a',
      modeId: 'low',
    })
    expect(resolveOpenTargetRun({ connections, opener, requested: { model: 'Model B' } })).toMatchObject({
      modelId: 'model-b',
      modeId: null,
    })
    expect(resolveOpenTargetRun({ connections, opener, requested: { connection: 'claude' } })).toMatchObject({
      connectionId: 'connection-2',
      driverId: 'claude-agent-sdk',
      modelId: null,
      modeId: null,
    })
    expect(
      resolveOpenTargetRun({ connections, opener, requested: { connection: 'connection-2', model: 'x', effort: 'y' } }),
    ).toMatchObject({ connectionId: 'connection-2', modelId: 'x', modeId: 'y' })
  })

  it('passes on an effort for a model whose levels the agent did not report', () => {
    expect(
      resolveOpenTargetRun({ connections, opener, requested: { model: 'model-c', effort: 'ultra' } }),
    ).toMatchObject({ outcome: 'resolved', modelId: 'model-c', modeId: 'ultra' })
  })

  it('refuses an unknown connection, model or effort and lists the valid values', () => {
    expect(resolveOpenTargetRun({ connections, opener, requested: { connection: 'gpt' } })).toEqual({
      outcome: 'refused',
      code: 'connection-unavailable',
      message: 'No connection "gpt". Valid connections: connection-1 (Codex), connection-2 (Claude).',
    })
    expect(resolveOpenTargetRun({ connections, opener, requested: { model: 'model-z' } })).toMatchObject({
      outcome: 'refused',
      code: 'model-unavailable',
      message: expect.stringContaining('Valid models: model-a, model-b, model-c.'),
    })
    expect(resolveOpenTargetRun({ connections, opener, requested: { effort: 'max' } })).toEqual({
      outcome: 'refused',
      code: 'effort-unavailable',
      message: 'Model A has no effort "max". Valid efforts: low, high.',
    })
    expect(resolveOpenTargetRun({ connections, opener, requested: { model: 'model-b', effort: 'low' } })).toEqual({
      outcome: 'refused',
      code: 'effort-unavailable',
      message: 'Model B offers no effort levels. Omit effort.',
    })
  })

  it("refuses when the opener's connection is gone and none is named", () => {
    expect(resolveOpenTargetRun({ connections: connections.slice(1), opener })).toMatchObject({
      outcome: 'refused',
      code: 'connection-unavailable',
    })
  })

  it('bounds the listed values', () => {
    const many = Array.from({ length: OPEN_TARGET_LISTED_MAX + 3 }, (_, index) => `v${index}`)
    expect(listValues(many)).toMatch(/, v19 and 3 more$/)
    expect(listValues([])).toBe('none')
  })
})

describe('the queued head of a conversation', () => {
  const head = (overrides: Partial<QueuedFollowUpHead> = {}): QueuedFollowUpHead => ({
    commandId: 'chat-message:1',
    issuedAt: '2026-12-01T10:00:00Z',
    taskId: 'task-1' as never,
    conversationId: 'conversation-1' as never,
    prompt: 'Any news?',
    position: 1,
    context: {
      projectId: 'p-1' as never,
      checkoutId: 'checkout-1' as never,
      driverId: 'codex-app-server',
      connectionId: 'connection-1',
      modelId: 'model-a',
      modeId: 'high',
      configValues: { agent: 'reviewer' },
      generation: 1,
      nativeSessionId: null,
      sessionStatus: null,
      runStatus: 'completed',
    },
    ...overrides,
  })

  it('keeps the model and effort the conversation last ran with when the message names none', () => {
    expect(commandForQueuedHead(head())).toMatchObject({
      modelId: 'model-a',
      modeId: 'high',
      configValues: { agent: 'reviewer' },
    })
  })

  it('takes the choice of a message that names one, the agent default included', () => {
    expect(commandForQueuedHead(head({ modelId: null, modeId: null }))).toMatchObject({ modelId: null, modeId: null })
    expect(commandForQueuedHead(head({ modelId: null, modeId: null }))?.configValues).toBeUndefined()
  })

  it('does not carry the model and effort to another connection', () => {
    const command = commandForQueuedHead(head({ connectionId: 'connection-2' }))
    expect(command?.modelId).toBeUndefined()
    expect(command?.modeId).toBeUndefined()
    expect(command?.configValues).toBeUndefined()
  })

  it('waits for a first run, waits behind an active run, promotes after a completed one and holds otherwise', () => {
    expect(queuedHeadDisposition(null)).toBe('awaitFirstRun')
    expect(queuedHeadDisposition('running')).toBe('wait')
    expect(queuedHeadDisposition('interruptRequested')).toBe('wait')
    expect(queuedHeadDisposition('completed')).toBe('promote')
    for (const status of ['failed', 'interrupted', 'uncertain']) expect(queuedHeadDisposition(status)).toBe('hold')
    expect(queuedHeadDisposition('failed', 'director')).toBe('promote')
    expect(queuedHeadDisposition('failed', 'chat')).toBe('hold')
    for (const status of ['interrupted', 'uncertain', 'recoveryRequired'])
      expect(queuedHeadDisposition(status, 'director')).toBe('hold')
  })
})
