import type { AcpRegistryAgent } from '@watchtower/shared/schemas/acp-registry'
import type { HarnessAuthMethod, HarnessAuthState } from '@watchtower/shared/schemas/harness-auth'
import type { HarnessDriver } from '@watchtower/shared/schemas/harness-drivers'
import { type HarnessInstallState, idleHarnessInstallState } from '@watchtower/shared/schemas/harness-install'
import type { HarnessInstanceEntry, HarnessInstanceView } from '@watchtower/shared/schemas/harness-settings'
import { describe, expect, it } from 'vitest'

import {
  acpSelectionIssue,
  buildHarnessInstance,
  type BuildInstanceInput,
  creationStep,
  fallbackInstanceId,
  getIdentityDraft,
  instanceIdIssue,
  isConfiguredRegistryAgent,
  isDriverDefaultInstance,
  normalizeAccentColor,
  registryAgentToRelease,
  registryProgressLabel,
  registrySearchRequest,
  resolveWizardNavigation,
  selectableRegistryAgents,
  setConfigValue,
  suggestInstanceId,
  updateIdentityDraft,
  visibleConfigFields,
  WIZARD_STEPS,
  wizardFeaturedDrivers,
  wizardFlow,
  wizardIdsInUse,
  wizardMoreDrivers,
} from '@/renderer/features/settings/harness-add-dialog-logic.js'
import { emptyEnvironmentDraft } from '@/renderer/features/settings/harness-environment-drafts.js'
import {
  authAccountDescription,
  authStartLabel,
  installActionLabel,
  installProgress,
  installStatusText,
  interactionUrl,
  isAuthActive,
  isInstallActive,
  selectedAuthMethod,
} from '@/renderer/features/settings/harness-setup-logic.js'

const agent = (id: string, patch: Partial<AcpRegistryAgent> = {}): AcpRegistryAgent => ({
  id,
  name: id,
  version: '1.0.0',
  description: '',
  authors: [],
  license: null,
  website: null,
  repository: null,
  icon: null,
  distribution: 'npx',
  integrity: 'sha256',
  ...patch,
})

const entry = (instanceId: string, instance: HarnessInstanceView): HarnessInstanceEntry<HarnessInstanceView> => ({
  instanceId,
  driver: instance.driver,
  isDefault: false,
  stored: true,
  enabled: true,
  instance,
})

const buildInput = (patch: Partial<BuildInstanceInput> = {}): BuildInstanceInput => ({
  flow: 'standard',
  driver: 'claude',
  label: '',
  accentColor: '',
  config: {},
  encryptionAvailable: true,
  agentId: null,
  local: { commandPath: '', argsText: '' },
  environment: [],
  ...patch,
})

describe('wizard flows', () => {
  it('chooses the flow from the driver and the local command switch', () => {
    expect(wizardFlow('claude', false)).toBe('standard')
    expect(wizardFlow('claude', true)).toBe('standard')
    expect(wizardFlow('acp-registry', false)).toBe('registry')
    expect(wizardFlow('acp-registry', true)).toBe('local')
  })

  it('labels the steps per flow', () => {
    expect(WIZARD_STEPS.standard).toEqual(['Provider', 'Identity', 'Config'])
    expect(WIZARD_STEPS.registry).toEqual(['Provider', 'Identity', 'Sign in'])
    expect(WIZARD_STEPS.local).toEqual(['Provider', 'Identity'])
  })

  it('creates a registry agent before its sign-in step and every other flow on its last step', () => {
    expect(creationStep('standard')).toBe(2)
    expect(creationStep('registry')).toBe(1)
    expect(creationStep('local')).toBe(1)
  })

  it('keeps the ACP driver out of the driver grids and lists each driver once', () => {
    const featured = wizardFeaturedDrivers().map(info => info.driver)
    const more = wizardMoreDrivers().map(info => info.driver)
    expect(featured).not.toContain('acp-registry')
    expect(more).not.toContain('acp-registry')
    expect(featured).toContain('antigravity')
    expect(more).toContain('gemini')
    expect(new Set([...featured, ...more]).size).toBe(featured.length + more.length)
  })
})

describe('resolveWizardNavigation', () => {
  const gates = [
    { step: 0, error: null },
    { step: 1, error: 'Enter an instance id.' },
  ]

  it('moves forward and back freely while no gate blocks', () => {
    expect(resolveWizardNavigation(0, 1, 3, gates)).toEqual({ kind: 'navigate', step: 1 })
    expect(resolveWizardNavigation(2, 0, 3, gates)).toEqual({ kind: 'navigate', step: 0 })
  })

  it('blocks a move past the identity step while its id is invalid, and reports the error on that step', () => {
    expect(resolveWizardNavigation(1, 2, 3, gates)).toEqual({
      kind: 'blocked',
      step: 1,
      error: 'Enter an instance id.',
    })
    expect(resolveWizardNavigation(0, 2, 3, gates)).toEqual({
      kind: 'blocked',
      step: 1,
      error: 'Enter an instance id.',
    })
  })

  it('stops at the first gate in step order, whatever order the gates are given in', () => {
    const both = [
      { step: 1, error: 'Bad id.' },
      { step: 0, error: 'Choose an agent.' },
    ]
    expect(resolveWizardNavigation(0, 2, 3, both)).toEqual({ kind: 'blocked', step: 0, error: 'Choose an agent.' })
  })

  it('never blocks going back past a failing gate', () => {
    expect(resolveWizardNavigation(2, 1, 3, gates)).toEqual({ kind: 'navigate', step: 1 })
    expect(resolveWizardNavigation(1, 0, 3, gates)).toEqual({ kind: 'navigate', step: 0 })
  })

  it('clamps the target to the steps that exist', () => {
    expect(resolveWizardNavigation(0, 9, 2, [])).toEqual({ kind: 'navigate', step: 1 })
    expect(resolveWizardNavigation(1, -4, 2, [])).toEqual({ kind: 'navigate', step: 0 })
  })
})

describe('instance ids', () => {
  it('offers the driver kind first and then numbered ids', () => {
    expect(fallbackInstanceId('claude', new Set())).toBe('claude')
    expect(fallbackInstanceId('claude', new Set(['claude']))).toBe('claude_2')
    expect(fallbackInstanceId('claude', new Set(['claude', 'claude_2']))).toBe('claude_3')
  })

  it('derives the id from the label and skips taken ids', () => {
    const taken = new Set(['claude', 'claude_work'])
    expect(suggestInstanceId('claude', 'Work', new Set(['claude']))).toBe('claude_work')
    expect(suggestInstanceId('claude', 'Work', taken)).toBe('claude_work_2')
  })

  it('falls back to the driver kind for an empty, default or unusable label', () => {
    const taken = new Set(['claude'])
    expect(suggestInstanceId('claude', '', taken)).toBe('claude_2')
    expect(suggestInstanceId('claude', '  ', taken)).toBe('claude_2')
    expect(suggestInstanceId('claude', 'claude code', taken)).toBe('claude_2')
    expect(suggestInstanceId('claude', '日本語', taken)).toBe('claude_2')
  })

  it('names the ACP driver id with its hyphen intact', () => {
    expect(suggestInstanceId('acp-registry', 'Local ACP', new Set())).toBe('acp-registry_local_acp')
    expect(instanceIdIssue('acp-registry_local_acp', new Set())).toBeNull()
  })

  it('reports an invalid or taken id', () => {
    expect(instanceIdIssue('', new Set())).toBe('Enter an instance id.')
    expect(instanceIdIssue('1abc', new Set())).toContain('Start with a letter')
    expect(instanceIdIssue('a'.repeat(65), new Set())).toContain('at most 64')
    expect(instanceIdIssue('claude_work', new Set(['claude_work']))).toBe('An instance with this id already exists.')
    expect(instanceIdIssue('claude_work', new Set(['claude']))).toBeNull()
  })
})

describe('wizardIdsInUse', () => {
  const entries = [
    { instanceId: 'claude', stored: false },
    { instanceId: 'codex', stored: true },
    { instanceId: 'gemini', stored: false },
    { instanceId: 'claude_work', stored: true },
  ]

  it('frees the default id of a driver whose default is not shown, so it is set up in place', () => {
    const used = wizardIdsInUse('gemini', entries, new Set(['claude']))
    expect(used.has('gemini')).toBe(false)
    expect(suggestInstanceId('gemini', '', used)).toBe('gemini')
    expect(instanceIdIssue('gemini', used)).toBeNull()
  })

  it('keeps shown and stored ids taken, so a visible default gets the next free id', () => {
    const used = wizardIdsInUse('claude', entries, new Set(['claude']))
    expect(used.has('claude')).toBe(true)
    expect(used.has('codex')).toBe(true)
    expect(used.has('claude_work')).toBe(true)
    expect(suggestInstanceId('claude', '', used)).toBe('claude_2')
    expect(instanceIdIssue('claude', used)).toBe('An instance with this id already exists.')
  })

  it('frees the default id of a driver that was only switched off and is hidden, so Add provider re-enables it', () => {
    const toggled = [...entries, { instanceId: 'grok', stored: true }]
    const used = wizardIdsInUse('grok', toggled, new Set(['claude']))
    expect(used.has('grok')).toBe(false)
    expect(suggestInstanceId('grok', '', used)).toBe('grok')
    expect(isDriverDefaultInstance('grok', 'grok')).toBe(true)
    // Listed, the same stored default keeps its id.
    expect(wizardIdsInUse('grok', toggled, new Set(['grok'])).has('grok')).toBe(true)
    // Other drivers never take it.
    expect(wizardIdsInUse('claude', toggled, new Set()).has('grok')).toBe(true)
  })

  it('reserves the default ids of other drivers even when they are hidden', () => {
    const used = wizardIdsInUse('claude', entries, new Set())
    expect(used.has('gemini')).toBe(true)
    expect(used.has('claude')).toBe(false)
  })

  it('knows which id is the driver default instance, which needs upsert instead of create', () => {
    expect(isDriverDefaultInstance('gemini', 'gemini')).toBe(true)
    expect(isDriverDefaultInstance('gemini', 'gemini_2')).toBe(false)
    expect(isDriverDefaultInstance('claude', 'gemini')).toBe(false)
    expect(isDriverDefaultInstance('acp-registry', 'acp-registry')).toBe(false)
  })
})

describe('identity drafts', () => {
  it('keeps one draft per driver, so switching drivers does not lose typing', () => {
    let drafts = updateIdentityDraft({}, 'claude', { label: 'Work' })
    drafts = updateIdentityDraft(drafts, 'codex', { label: 'Home', accentColor: '#3b82f6' })
    drafts = updateIdentityDraft(drafts, 'claude', { instanceIdOverride: 'claude_w' })
    expect(getIdentityDraft(drafts, 'claude')).toEqual({
      label: 'Work',
      accentColor: '',
      instanceIdOverride: 'claude_w',
    })
    expect(getIdentityDraft(drafts, 'codex')).toEqual({
      label: 'Home',
      accentColor: '#3b82f6',
      instanceIdOverride: null,
    })
    expect(getIdentityDraft(drafts, 'grok')).toEqual({ label: '', accentColor: '', instanceIdOverride: null })
  })

  it('normalises a valid accent colour and rejects the rest', () => {
    expect(normalizeAccentColor(' #3B82F6 ')).toBe('#3b82f6')
    expect(normalizeAccentColor('')).toBeNull()
    expect(normalizeAccentColor('blue')).toBeNull()
    expect(normalizeAccentColor('#fff')).toBeNull()
  })
})

describe('ACP Registry', () => {
  it('lists every agent for an empty query and searches a trimmed one', () => {
    expect(registrySearchRequest('')).toEqual({ query: '', limit: 512 })
    expect(registrySearchRequest('   ')).toEqual({ query: '', limit: 512 })
    expect(registrySearchRequest('  gem  ')).toEqual({ query: 'gem' })
    expect(registrySearchRequest('x'.repeat(500)).query).toHaveLength(120)
  })

  it('leaves out agents that are a driver of their own', () => {
    const agents = [
      agent('claude-acp'),
      agent('codex-acp'),
      agent('antigravity-acp'),
      agent('goose-extra'),
      agent('mine'),
    ]
    expect(selectableRegistryAgents(agents).map(item => item.id)).toEqual(['goose-extra', 'mine'])
  })

  it('knows which registry agents are already configured', () => {
    const entries = [
      entry('acp-registry_mine', { driver: 'acp-registry', config: { source: 'registry', agentId: 'mine' } }),
      entry('acp-registry_local', {
        driver: 'acp-registry',
        config: { source: 'local', agentId: 'other', commandPath: '/bin/x' },
      }),
      entry('claude_2', { driver: 'claude', config: { agentId: 'third' } }),
    ]
    expect(isConfiguredRegistryAgent(entries, 'mine')).toBe(true)
    expect(isConfiguredRegistryAgent(entries, 'other')).toBe(false)
    expect(isConfiguredRegistryAgent(entries, 'third')).toBe(false)
    expect(isConfiguredRegistryAgent([], 'mine')).toBe(false)
  })

  it('releases a registry agent only when no other instance runs it', () => {
    const mine = entry('acp-registry_mine', {
      driver: 'acp-registry',
      config: { source: 'registry', agentId: 'mine' },
    })
    const twin = entry('acp-registry_twin', {
      driver: 'acp-registry',
      config: { source: 'registry', agentId: 'mine' },
    })
    const local = entry('acp-registry_local', {
      driver: 'acp-registry',
      config: { source: 'local', agentId: 'mine', commandPath: '/bin/x' },
    })
    const claude = entry('claude_2', { driver: 'claude' })
    expect(registryAgentToRelease([mine, claude], 'acp-registry_mine')).toBe('mine')
    // A local command never counts as running a registry agent, so it does not keep the files in use.
    expect(registryAgentToRelease([mine, local], 'acp-registry_mine')).toBe('mine')
    expect(registryAgentToRelease([mine, twin], 'acp-registry_mine')).toBeNull()
    expect(registryAgentToRelease([mine, local], 'acp-registry_local')).toBeNull()
    expect(registryAgentToRelease([mine, claude], 'claude_2')).toBeNull()
    expect(registryAgentToRelease([mine], 'missing')).toBeNull()
  })

  it('says Downloading for a binary and Preparing for a package', () => {
    expect(registryProgressLabel('binary')).toBe('Downloading')
    expect(registryProgressLabel('npx')).toBe('Preparing')
    expect(registryProgressLabel('uvx')).toBe('Preparing')
  })

  it('needs a chosen agent for the registry flow and an executable for the local flow', () => {
    expect(acpSelectionIssue('registry', { agentId: null, commandPath: '' })).toContain('Choose an agent')
    expect(acpSelectionIssue('registry', { agentId: 'mine', commandPath: '' })).toBeNull()
    expect(acpSelectionIssue('local', { agentId: null, commandPath: '  ' })).toBe('Enter the executable to run.')
    expect(acpSelectionIssue('local', { agentId: null, commandPath: '/bin/agent' })).toBeNull()
    expect(acpSelectionIssue('standard', { agentId: null, commandPath: '' })).toBeNull()
  })
})

describe('config form', () => {
  it('shows the generic runtime fields of a CLI driver and hides model preferences', () => {
    const keys = visibleConfigFields('claude', {}, true).map(field => field.key)
    expect(keys).toEqual(['binaryPath', 'homePath', 'launchArgs'])
  })

  it('shows Antigravity fields only for the sign-in methods that use them', () => {
    const keysFor = (authMethod?: string, encryption = true) =>
      visibleConfigFields('antigravity', authMethod ? { authMethod } : {}, encryption).map(field => field.key)
    expect(keysFor()).toEqual(['authMethod', 'binaryPath'])
    expect(keysFor('oauth-business')).toEqual(['authMethod', 'gcpProject', 'gcpLocation', 'binaryPath'])
    expect(keysFor('gemini-api-key')).toEqual(['authMethod', 'apiKey', 'binaryPath'])
    expect(keysFor('agent-platform')).toEqual(['authMethod', 'apiKey', 'gcpProject', 'gcpLocation', 'binaryPath'])
    expect(keysFor('gemini-api-key', false)).toEqual(['authMethod', 'binaryPath'])
  })

  it('removes a field when its value is emptied', () => {
    const draft = setConfigValue({ binaryPath: '/bin/claude' }, 'launchArgs', '--a')
    expect(draft).toEqual({ binaryPath: '/bin/claude', launchArgs: '--a' })
    expect(setConfigValue(draft, 'binaryPath', '')).toEqual({ launchArgs: '--a' })
    expect(draft).toEqual({ binaryPath: '/bin/claude', launchArgs: '--a' })
  })
})

describe('buildHarnessInstance', () => {
  it('builds an enabled instance with only the fields that were filled in', () => {
    const result = buildHarnessInstance(
      buildInput({
        label: '  Work  ',
        accentColor: '#3B82F6',
        config: { binaryPath: ' /opt/claude ', launchArgs: '--verbose\n\n  \n--model x', homePath: '' },
      }),
    )
    expect(result).toEqual({
      ok: true,
      instance: {
        driver: 'claude',
        enabled: true,
        displayName: 'Work',
        accentColor: '#3b82f6',
        config: { binaryPath: '/opt/claude', launchArgs: ['--verbose', '--model x'] },
      },
    })
  })

  it('leaves out an empty label, colour and config', () => {
    expect(buildHarnessInstance(buildInput())).toEqual({ ok: true, instance: { driver: 'claude', enabled: true } })
  })

  it('rejects launch arguments that carry credentials', () => {
    const result = buildHarnessInstance(buildInput({ config: { launchArgs: '--api-key=abc' } }))
    expect(result.ok).toBe(false)
  })

  it('rejects a binary path with a NUL character', () => {
    const result = buildHarnessInstance(buildInput({ config: { binaryPath: '/bin/a\0b' } }))
    expect(result.ok).toBe(false)
  })

  it('needs a GCP project for Gemini Enterprise', () => {
    const base = buildInput({ driver: 'antigravity' as HarnessDriver, config: { authMethod: 'oauth-business' } })
    expect(buildHarnessInstance(base)).toEqual({ ok: false, message: 'Enter the GCP project for Gemini Enterprise.' })
    const filled = buildHarnessInstance({ ...base, config: { authMethod: 'oauth-business', gcpProject: 'proj' } })
    expect(filled).toMatchObject({
      ok: true,
      instance: { config: { authMethod: 'oauth-business', gcpProject: 'proj' } },
    })
  })

  it('sends an API key only when its field is shown', () => {
    const config = { authMethod: 'oauth-personal', apiKey: 'secret' }
    const personal = buildHarnessInstance(buildInput({ driver: 'antigravity', config }))
    expect(personal).toMatchObject({ ok: true, instance: { config: { authMethod: 'oauth-personal' } } })
    const keyed = buildHarnessInstance(
      buildInput({ driver: 'antigravity', config: { ...config, authMethod: 'gemini-api-key' } }),
    )
    expect(keyed).toMatchObject({ ok: true, instance: { config: { apiKey: 'secret' } } })
    const noStorage = buildHarnessInstance(
      buildInput({
        driver: 'antigravity',
        encryptionAvailable: false,
        config: { ...config, authMethod: 'gemini-api-key' },
      }),
    )
    expect(JSON.stringify(noStorage)).not.toContain('secret')
  })

  it('builds a registry agent instance', () => {
    expect(
      buildHarnessInstance(
        buildInput({ flow: 'registry', driver: 'acp-registry', label: 'Goose X', agentId: 'goose-x' }),
      ),
    ).toEqual({
      ok: true,
      instance: {
        driver: 'acp-registry',
        enabled: true,
        displayName: 'Goose X',
        config: { source: 'registry', agentId: 'goose-x', distribution: 'auto' },
      },
    })
    expect(buildHarnessInstance(buildInput({ flow: 'registry', driver: 'acp-registry' })).ok).toBe(false)
  })

  it('builds a local ACP command with its arguments and environment', () => {
    const plain = { ...emptyEnvironmentDraft('a'), name: 'DEBUG', value: '1' }
    const secret = { ...emptyEnvironmentDraft('b'), name: 'TOKEN', value: 'abc', sensitive: true }
    const result = buildHarnessInstance(
      buildInput({
        flow: 'local',
        driver: 'acp-registry',
        label: 'Local ACP',
        local: { commandPath: ' /usr/bin/agent ', argsText: '--acp\n--stdio' },
        environment: [plain, secret, emptyEnvironmentDraft('blank')],
      }),
    )
    expect(result).toEqual({
      ok: true,
      instance: {
        driver: 'acp-registry',
        enabled: true,
        displayName: 'Local ACP',
        config: { source: 'local', commandPath: '/usr/bin/agent', commandArgs: ['--acp', '--stdio'] },
        environment: [
          { name: 'DEBUG', sensitive: false, value: '1' },
          { name: 'TOKEN', sensitive: true, value: 'abc' },
        ],
      },
    })
  })

  it('needs the executable of a local command and a valid environment name', () => {
    const local = buildInput({ flow: 'local', driver: 'acp-registry' })
    expect(buildHarnessInstance(local)).toEqual({
      ok: false,
      message: 'Enter the executable to run.',
      field: 'commandPath',
    })
    const bad = { ...emptyEnvironmentDraft('a'), name: '1BAD', value: 'x' }
    const result = buildHarnessInstance({
      ...local,
      local: { commandPath: '/bin/a', argsText: '' },
      environment: [bad],
    })
    expect(result).toMatchObject({ ok: false, field: 'environment' })
  })

  it('names the Provider-step field a local command failure belongs to', () => {
    const local = buildInput({ flow: 'local', driver: 'acp-registry' })
    expect(buildHarnessInstance({ ...local, local: { commandPath: '/bin/a\0b', argsText: '' } })).toMatchObject({
      ok: false,
      field: 'commandPath',
    })
    expect(
      buildHarnessInstance({ ...local, local: { commandPath: '/bin/a', argsText: '--api-key=abc' } }),
    ).toMatchObject({ ok: false, field: 'args' })
    // A standard driver's failure belongs to its own form, not to the Provider step.
    expect(buildHarnessInstance(buildInput({ config: { binaryPath: '/bin/a\0b' } }))).not.toHaveProperty('field')
  })
})

describe('Managed Runtime install', () => {
  const state = (patch: Partial<HarnessInstallState> = {}): HarnessInstallState => ({
    ...idleHarnessInstallState('antigravity'),
    canInstall: true,
    ...patch,
  })
  const context = { usesCustomBinary: false, enabled: true }

  it('treats downloading, extracting and verifying as active', () => {
    expect(isInstallActive(null)).toBe(false)
    expect(isInstallActive(state())).toBe(false)
    for (const phase of ['downloading', 'extracting', 'verifying'] as const)
      expect(isInstallActive(state({ phase }))).toBe(true)
    expect(isInstallActive(state({ phase: 'failed' }))).toBe(false)
  })

  it('describes the status in one line', () => {
    expect(installStatusText(null, context)).toBe('Checking the runtime.')
    expect(
      installStatusText(state({ phase: 'downloading', downloadedBytes: 1_500_000, totalBytes: null }), context),
    ).toBe('Downloading 1.5 MB.')
    expect(
      installStatusText(state({ phase: 'downloading', downloadedBytes: 2_000_000, totalBytes: 10_000_000 }), context),
    ).toBe('Downloading 2.0 MB of 10.0 MB.')
    expect(installStatusText(state({ phase: 'extracting' }), context)).toBe('Extracting the runtime.')
    expect(installStatusText(state({ phase: 'verifying' }), context)).toBe('Checking the downloaded runtime.')
    expect(installStatusText(state({ installedVersion: '1.2.0', version: '1.2.0' }), context)).toBe(
      'Installed, version 1.2.0.',
    )
    expect(installStatusText(state({ installedVersion: '1.2.0', version: '1.3.0' }), context)).toBe(
      'Installed, version 1.2.0. Version 1.3.0 is available.',
    )
    expect(installStatusText(state({ totalBytes: 12_300_000 }), context)).toBe('13 MB download.')
    expect(installStatusText(state(), context)).toBe('Not installed.')
    expect(installStatusText(state(), { usesCustomBinary: true, enabled: true })).toBe('Uses the custom binary path.')
    expect(installStatusText(state(), { usesCustomBinary: true, enabled: false })).toBe(
      'The custom binary path has not been checked.',
    )
  })

  it('picks the install button text from what is installed and what failed', () => {
    expect(installActionLabel(null)).toBeNull()
    expect(installActionLabel(state({ canInstall: false }))).toBeNull()
    expect(installActionLabel(state({ phase: 'downloading' }))).toBeNull()
    expect(installActionLabel(state())).toBe('Install')
    expect(installActionLabel(state({ phase: 'failed' }))).toBe('Retry installation')
    expect(installActionLabel(state({ phase: 'cancelled' }))).toBe('Retry installation')
    expect(installActionLabel(state({ installedVersion: '1.0.0', version: '1.1.0' }))).toBe('Update')
    expect(installActionLabel(state({ installedVersion: '1.0.0', version: '1.0.0' }))).toBe('Reinstall')
    expect(installActionLabel(state({ installedVersion: '1.0.0' }))).toBe('Reinstall')
  })

  it('reports download progress only while the size is known', () => {
    expect(installProgress(state({ phase: 'downloading', downloadedBytes: 5, totalBytes: 10 }))).toEqual({
      value: 5,
      max: 10,
    })
    expect(installProgress(state({ phase: 'downloading', downloadedBytes: 20, totalBytes: 10 }))).toEqual({
      value: 10,
      max: 10,
    })
    expect(installProgress(state({ phase: 'downloading', downloadedBytes: 5, totalBytes: null }))).toBeNull()
    expect(installProgress(state({ phase: 'extracting', totalBytes: 10 }))).toBeNull()
    expect(installProgress(null)).toBeNull()
  })
})

describe('sign-in', () => {
  const browser: HarnessAuthMethod = {
    id: 'google',
    label: 'Google account',
    description: null,
    interaction: 'browser',
  }
  const key: HarnessAuthMethod = { id: 'key', label: 'API key', description: null, interaction: 'credentials' }
  const auth = (patch: Partial<HarnessAuthState> = {}): HarnessAuthState => ({
    instanceId: 'antigravity',
    phase: 'idle',
    flowId: null,
    methods: [browser, key],
    methodId: null,
    interaction: null,
    signedIn: false,
    account: null,
    message: null,
    ...patch,
  })

  it('knows when a flow is running', () => {
    expect(isAuthActive(null)).toBe(false)
    expect(isAuthActive(auth())).toBe(false)
    for (const phase of ['starting', 'waiting', 'verifying'] as const) expect(isAuthActive(auth({ phase }))).toBe(true)
    expect(isAuthActive(auth({ phase: 'failed' }))).toBe(false)
  })

  it('selects the chosen method while it is offered, else the flow method', () => {
    expect(selectedAuthMethod(null, 'key')).toBeNull()
    expect(selectedAuthMethod(auth(), 'key')).toBe(key)
    expect(selectedAuthMethod(auth({ methodId: 'google' }), 'gone')).toBe(browser)
    expect(selectedAuthMethod(auth(), 'gone')).toBeNull()
  })

  it('names the sign-in button for the state and the method', () => {
    expect(authStartLabel(auth(), browser)).toBe('Sign in')
    expect(authStartLabel(auth(), key)).toBe('Connect')
    expect(authStartLabel(auth({ signedIn: true }), browser)).toBe('Change account')
    expect(authStartLabel(auth({ phase: 'failed' }), browser)).toBe('Retry sign-in')
    expect(authStartLabel(auth({ phase: 'cancelled' }), key)).toBe('Retry connection')
    expect(authStartLabel(auth({ phase: 'waiting' }), browser)).toBeNull()
  })

  it('describes the account row', () => {
    expect(authAccountDescription(auth(), browser)).toBe('Sign in to use this instance.')
    expect(authAccountDescription(auth(), key)).toBe('Connect to load models.')
    expect(authAccountDescription(auth({ signedIn: true }), browser)).toBe('Signed in.')
    expect(authAccountDescription(auth({ signedIn: true, account: 'me@example.com' }), browser)).toBe(
      'Signed in as me@example.com.',
    )
    expect(authAccountDescription(auth({ methods: [] }), null)).toContain('no in-app sign-in')
    expect(authAccountDescription(auth({ phase: 'starting', message: 'Opening.' }), browser)).toBe('Opening.')
    expect(authAccountDescription(auth({ phase: 'verifying' }), key)).toBe('Checking credentials and loading models…')
    expect(authAccountDescription(auth({ phase: 'waiting' }), browser)).toBe('Finish signing in in your browser.')
    expect(
      authAccountDescription(
        auth({ phase: 'waiting', interaction: { type: 'credentials', id: 'i', fields: [] } }),
        key,
      ),
    ).toBe('Enter your credentials below.')
  })

  it('finds the https link of a browser or device-code interaction', () => {
    expect(
      interactionUrl({
        type: 'browser',
        id: 'i',
        url: 'https://x.test/a',
        requiresConsent: false,
        acceptsCallback: true,
      }),
    ).toBe('https://x.test/a')
    expect(interactionUrl({ type: 'deviceCode', id: 'i', code: 'AB-12', url: 'https://x.test/d' })).toBe(
      'https://x.test/d',
    )
    expect(interactionUrl({ type: 'credentials', id: 'i', fields: [] })).toBeNull()
    expect(interactionUrl(null)).toBeNull()
  })
})
