import * as NodeServices from '@effect/platform-node/NodeServices'
import type { AgentRequest } from '@watchtower/shared/schemas/execution'
import { agentRunIdSchema } from '@watchtower/shared/schemas/workspace'
import type { WorkspaceConnection } from '@watchtower/shared/schemas/workspace-connections'
import { describe, expect, it } from '@watchtower/test-support/effect'
import * as Config from 'effect/Config'
import * as ConfigProvider from 'effect/ConfigProvider'
import * as Effect from 'effect/Effect'
import * as Schema from 'effect/Schema'

import { desktopDataDirectory } from '../src/data-directory.js'
import { requestSummary, simpleDecision } from '../src/requests.js'
import { matchConnections } from '../src/start-chat.js'

const runId = Schema.decodeSync(agentRunIdSchema)('run-1')

const approval = (options: AgentRequest['options'], extra: Partial<AgentRequest> = {}): AgentRequest => ({
  requestId: 'request-1',
  runId,
  generation: 1,
  kind: 'approval',
  prompt: 'Run a command',
  questions: [],
  ...(options ? { options } : {}),
  ...extra,
})

const connection = (connectionId: string, label: string, harnessKind: string): WorkspaceConnection => ({
  connectionId,
  label,
  harnessKind,
  driverId: 'acp',
  provenance: 'path',
  availability: 'available',
  capabilities: 'unknown',
})

describe('approve and deny', () => {
  it('never grants more than the one action', () => {
    const once = { id: 'once', label: 'Once', kind: 'allow', scope: 'once' } as const
    const session = {
      id: 'session',
      label: 'This session',
      kind: 'allow',
      scope: 'session',
      decision: { kind: 'approve', optionId: 'session' },
    } as const
    const always = {
      id: 'always',
      label: 'Always',
      kind: 'allowAlways',
      scope: 'persistent',
      decision: { kind: 'approve', optionId: 'always' },
    } as const

    expect(simpleDecision(approval([always, session, once]), 'approve')).toEqual({ kind: 'approve', optionId: 'once' })
    expect(simpleDecision(approval([always, session]), 'approve')).toBeNull()
  })

  it('answers an approval without options directly, and never a question', () => {
    expect(simpleDecision(approval(undefined), 'deny')).toEqual({ kind: 'deny' })
    expect(simpleDecision(approval(undefined, { kind: 'question' }), 'approve')).toBeNull()
  })

  it('shows the exact command, without the control sequences an agent put in it', () => {
    const request = approval(undefined, { tool: { category: 'command', command: 'rm -r build\u001b[2K\r' } })
    expect(requestSummary(request)).toBe('Run a command\n  rm -r build[2K')
  })

  it('show every part of the action', () => {
    const description = '{"repo":"acme/prod"}'
    const tool = {
      category: 'other',
      command: 'rm -r build',
      cwd: '/srv/prod',
      url: 'https://example.com',
      description,
    } as const
    expect(requestSummary(approval(undefined, { tool }))).toBe(
      ['Run a command', 'rm -r build', 'in /srv/prod', 'https://example.com', description].join('\n  '),
    )
  })
})

describe('choosing an agent by name', () => {
  const personal = connection('claude-1', 'Claude Personal', 'claude')
  const work = connection('claude-2', 'Claude Work', 'claude')

  it('prefers an id, then a label, then the harness', () => {
    expect(matchConnections([personal, work], 'claude-2')).toEqual([work])
    expect(matchConnections([personal, work], 'claude personal')).toEqual([personal])
    expect(matchConnections([personal, work], 'claude')).toEqual([personal, work])
    expect(matchConnections([personal, work], 'codex')).toEqual([])
  })
})

describe('the default data folder', () => {
  const directory = (platform: NodeJS.Platform, env: Record<string, string>) =>
    desktopDataDirectory(platform).pipe(
      Effect.provide(NodeServices.layer),
      Effect.provideService(ConfigProvider.ConfigProvider, ConfigProvider.fromEnv({ env })),
    )

  it.effect("is the desktop app's on macOS and Linux", () =>
    Effect.gen(function* () {
      expect(yield* directory('darwin', { HOME: '/u' })).toBe('/u/Library/Application Support/watchtower-desktop')
      expect(yield* directory('linux', { HOME: '/u' })).toBe('/u/.config/watchtower-desktop')
      expect(yield* directory('linux', { HOME: '/u', XDG_CONFIG_HOME: '/x' })).toBe('/x/watchtower-desktop')
    }).pipe(Effect.when(Effect.sync(() => process.platform !== 'win32'))),
  )

  it.effect('fails without a home folder', () =>
    Effect.gen(function* () {
      expect(yield* Effect.flip(directory('linux', {}))).toBeInstanceOf(Config.ConfigError)
    }),
  )
})
