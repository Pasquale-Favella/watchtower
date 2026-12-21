import type { CoachHarnessRow } from '@watchtower/shared/schemas/agents'
import { harnessConfigFormFields } from '@watchtower/shared/schemas/harness-driver-config'
import type { HarnessMaintenanceRow, HarnessVersionAdvisory } from '@watchtower/shared/schemas/harness-maintenance'
import { HARNESS_KINDS, type HarnessSettingsView } from '@watchtower/shared/schemas/harness-settings'
import { describe, expect, it } from 'vitest'

import {
  acpRegistryIconUrlForAgent,
  resolveAcpRegistryIconUrl,
} from '@/renderer/features/harnesses/acp-registry-icon-url.js'
import {
  formatVersionLabel,
  instanceIconUrl,
  isToggledOffDefault,
  maskEmail,
  mergeHarnessEntries,
  mergeHarnessInstances,
  resolveSelectedInstanceId,
  sortHarnessInstances,
  splitAuthEmail,
  visibleHarnessInstances,
} from '@/renderer/features/harnesses/harness-state.js'
import {
  editEnvironmentDraftValue,
  emptyEnvironmentDraft,
  environmentDraftsToInput,
  environmentToDrafts,
  isEnvironmentUnchanged,
  reconcileEnvironmentDrafts,
  renameEnvironmentDraft,
  setDraftSensitive,
} from '@/renderer/features/settings/harness-environment-drafts.js'
import {
  applyModelOrder,
  buildModelList,
  checkCustomModel,
  filterModelRows,
  modelCounts,
  modelCountsLabel,
  moveModel,
  nextHiddenForBulk,
  toggleSlug,
} from '@/renderer/features/settings/harness-model-list.js'
import {
  binaryPathIssue,
  commitConfigField,
  configFieldSwitch,
  configFieldText,
  configSecretStored,
  launchArgsIssue,
  redactSentSecrets,
  withInstanceConfig,
} from '@/renderer/features/settings/harness-runtime-config.js'
import {
  advisoryPresentation,
  describeUpdateState,
  formatLastChecked,
  latestCheckedAt,
  supportsMaintenance,
  updateAllTooltip,
  updateCandidates,
} from '@/renderer/features/updates/harness-updates.js'
import { hexToHsv, hsvToHex, isHexColor } from '@/renderer/platform/lib/color.js'
import { SETTINGS_PANES } from '@/renderer/platform/lib/settings-dialog-navigation.js'

const row = (kind: string, patch: Partial<CoachHarnessRow> = {}): CoachHarnessRow => ({
  instanceId: kind,
  kind,
  displayName: kind,
  status: 'ready',
  auth: { status: 'configured' },
  version: '1.0.0',
  binaryPath: `/bin/${kind}`,
  ...patch,
})

const advisory = (patch: Partial<HarnessVersionAdvisory> = {}): HarnessVersionAdvisory => ({
  status: 'behind_latest',
  ownership: 'npm',
  currentVersion: '1.0.0',
  latestVersion: '1.1.0',
  updateCommand: 'npm install -g thing@latest',
  canUpdate: true,
  ...patch,
})

const maintenance = (
  kind: HarnessMaintenanceRow['driver'],
  patch: Partial<HarnessVersionAdvisory> = {},
): HarnessMaintenanceRow => ({
  instanceId: kind,
  driver: kind,
  advisory: advisory(patch),
  updateState: null,
  checkedAt: '2026-11-24T10:00:00.000Z',
})

const settings = (instances: HarnessSettingsView['instances'] = {}): HarnessSettingsView => ({
  automaticUpdateChecks: true,
  encryptionAvailable: true,
  instances,
})

describe('settings navigation', () => {
  it('lists Providers in the Workspace group and calls the analytics sources pane Sources', () => {
    expect(SETTINGS_PANES.workspace.find(pane => pane.id === 'harnesses')?.label).toBe('Providers')
    expect(SETTINGS_PANES.analytics.find(pane => pane.id === 'providers')?.label).toBe('Sources')
    expect(SETTINGS_PANES.workspace.map(pane => pane.label)).toEqual(['Agent defaults', 'Providers', 'Source control'])
  })
})

describe('mergeHarnessEntries', () => {
  it('yields one entry per Harness kind', () => {
    expect(mergeHarnessEntries({ settings: null, rows: null, maintenance: null }).map(entry => entry.kind)).toEqual([
      ...HARNESS_KINDS,
    ])
  })

  it('is pending until the first lifecycle snapshot, then not installed for missing kinds', () => {
    expect(mergeHarnessEntries({ settings: settings(), rows: null, maintenance: null })[0]?.tone).toBe('pending')
    const loaded = mergeHarnessEntries({ settings: settings(), rows: [row('claude')], maintenance: null })
    expect(loaded.find(entry => entry.kind === 'claude')?.tone).toBe('ready')
    expect(loaded.find(entry => entry.kind === 'codex')?.tone).toBe('not-installed')
  })

  it('applies identity settings and disables a Harness', () => {
    const entries = mergeHarnessEntries({
      settings: settings({
        claude: { driver: 'claude', displayName: 'Work Claude', accentColor: '#3b82f6', enabled: false },
      }),
      rows: [row('claude')],
      maintenance: null,
    })
    const claude = entries.find(entry => entry.kind === 'claude')
    expect(claude).toMatchObject({
      displayName: 'Work Claude',
      accentColor: '#3b82f6',
      enabled: false,
      tone: 'disabled',
    })
    expect(claude?.auth).toBeNull()
  })

  it('uses the lifecycle message as the headline of a warning', () => {
    const entries = mergeHarnessEntries({
      settings: settings(),
      rows: [
        row('codex', {
          status: 'warning',
          message: 'Codex is not signed in',
          auth: { status: 'unauthenticated', loginCommand: 'codex login' },
        }),
      ],
      maintenance: null,
    })
    const codex = entries.find(entry => entry.kind === 'codex')
    expect(codex).toMatchObject({ tone: 'warning', headline: 'Codex is not signed in', detail: 'Needs attention' })
    expect(codex?.auth).toEqual({ label: 'Not signed in', signedIn: false, loginCommand: 'codex login' })
  })

  it('flags updates only for detected, enabled Harnesses Watchtower can update', () => {
    const entries = mergeHarnessEntries({
      settings: settings({ gemini: { driver: 'gemini', enabled: false } }),
      rows: [row('claude'), row('codex'), row('gemini')],
      maintenance: [
        maintenance('claude'),
        maintenance('codex', { canUpdate: false, manualReason: 'Installed by WinGet.' }),
        maintenance('gemini'),
        maintenance('goose'),
      ],
    })
    expect(entries.find(entry => entry.kind === 'claude')).toMatchObject({ updateAvailable: true, canUpdate: true })
    expect(entries.find(entry => entry.kind === 'codex')).toMatchObject({ updateAvailable: true, canUpdate: false })
    expect(entries.find(entry => entry.kind === 'gemini')?.canUpdate).toBe(false)
    expect(entries.find(entry => entry.kind === 'goose')?.canUpdate).toBe(false)
    expect(updateCandidates(entries).map(entry => entry.kind)).toEqual(['claude'])
  })

  it('does not offer an update that is already running', () => {
    const rows: HarnessMaintenanceRow[] = [
      {
        ...maintenance('claude'),
        updateState: { status: 'running', startedAt: null, finishedAt: null, message: null, outputTail: null },
      },
    ]
    const entries = mergeHarnessEntries({ settings: settings(), rows: [row('claude')], maintenance: rows })
    expect(updateCandidates(entries)).toEqual([])
  })

  it('lists the Harnesses an update-all would touch', () => {
    const entries = mergeHarnessEntries({
      settings: settings(),
      rows: [row('claude')],
      maintenance: [maintenance('claude')],
    })
    expect(updateAllTooltip(updateCandidates(entries))).toBe('Updates 1 Harness:\nClaude Code (1.0.0 to 1.1.0)')
    expect(updateAllTooltip([])).toContain('up to date')
  })
})

describe('instances', () => {
  const customInstance = (patch: Partial<HarnessSettingsView['instances'][string]> = {}) => ({
    driver: 'claude' as const,
    displayName: 'Work Claude',
    ...patch,
  })

  it('lists every default instance, then the ones the user added, with their own settings', () => {
    const items = mergeHarnessInstances({
      settings: settings({ claude_work: customInstance({ accentColor: '#3b82f6' }) }),
      rows: [row('claude'), row('claude_work')],
      maintenance: null,
    })
    expect(items.map(item => item.instanceId)).toEqual([...HARNESS_KINDS, 'antigravity', 'claude_work'])
    const work = items.find(item => item.instanceId === 'claude_work')
    expect(work).toMatchObject({
      driver: 'claude',
      isDefault: false,
      displayName: 'Work Claude',
      defaultName: 'Claude Code',
      accentColor: '#3b82f6',
      tone: 'ready',
    })
    expect(items.find(item => item.instanceId === 'claude')?.isDefault).toBe(true)
  })

  it('keeps Antigravity disabled until it is enabled and never lists a default for ACP agents', () => {
    const items = mergeHarnessInstances({ settings: settings(), rows: [], maintenance: null })
    expect(items.find(item => item.instanceId === 'antigravity')).toMatchObject({ enabled: false, tone: 'disabled' })
    expect(items.some(item => item.driver === 'acp-registry')).toBe(false)
    const enabled = mergeHarnessInstances({
      settings: settings({ antigravity: { driver: 'antigravity', enabled: true } }),
      rows: [],
      maintenance: null,
    })
    expect(enabled.find(item => item.instanceId === 'antigravity')?.enabled).toBe(true)
  })

  it('only addresses command-line default instances by kind for the sidebar update flow', () => {
    const entries = mergeHarnessEntries({
      settings: settings({ claude_work: customInstance(), antigravity: { driver: 'antigravity', enabled: true } }),
      rows: null,
      maintenance: null,
    })
    expect(entries.map(entry => entry.kind)).toEqual([...HARNESS_KINDS])
  })

  it('matches lifecycle rows and maintenance rows by instance id', () => {
    const items = mergeHarnessInstances({
      settings: settings({ claude_work: customInstance() }),
      rows: [row('claude', { version: '2.0.0' }), row('claude_work', { version: '1.0.0', message: 'Signed out' })],
      maintenance: [maintenance('claude')],
    })
    expect(items.find(item => item.instanceId === 'claude_work')).toMatchObject({ version: '1.0.0', advisory: null })
    expect(items.find(item => item.instanceId === 'claude')).toMatchObject({ version: '2.0.0', updateAvailable: true })
    expect(items.filter(supportsMaintenance).map(item => item.instanceId)).toEqual(expect.arrayContaining(['claude']))
    expect(items.find(item => item.instanceId === 'claude_work')).toMatchObject({ isDefault: false })
    expect(items.filter(item => !supportsMaintenance(item)).map(item => item.instanceId)).toEqual([
      'antigravity',
      'claude_work',
    ])
  })

  it('sorts detected instances first and keeps the rest in order', () => {
    const items = mergeHarnessInstances({
      settings: settings({ claude_work: customInstance() }),
      rows: [row('codex'), row('claude_work')],
      maintenance: null,
    })
    const sorted = sortHarnessInstances(items)
    // Disabled Antigravity is not "not installed", so it keeps its place between the detected ones.
    expect(sorted.slice(0, 3).map(item => item.instanceId)).toEqual(['codex', 'antigravity', 'claude_work'])
    expect(sorted.at(-1)?.tone).toBe('not-installed')
    expect(sorted).toHaveLength(items.length)
  })

  it('keeps a valid selection and otherwise falls back to the first detected instance', () => {
    const items = sortHarnessInstances(
      mergeHarnessInstances({ settings: settings(), rows: [row('codex'), row('claude')], maintenance: null }),
    )
    expect(resolveSelectedInstanceId('codex', items)).toBe('codex')
    expect(resolveSelectedInstanceId('claude_work', items)).toBe('claude')
    expect(resolveSelectedInstanceId(null, items)).toBe('claude')
    expect(resolveSelectedInstanceId('claude', [])).toBeNull()
  })

  it('shows a registry agent icon only for registry agents with a valid id', () => {
    const base = { driver: 'acp-registry' as const }
    expect(instanceIconUrl({ ...base, settings: { driver: 'acp-registry', config: { agentId: 'kilo' } } })).toBe(
      'https://cdn.agentclientprotocol.com/registry/v1/latest/kilo.svg',
    )
    expect(
      instanceIconUrl({ ...base, settings: { driver: 'acp-registry', config: { source: 'local', agentId: 'kilo' } } }),
    ).toBeNull()
    expect(
      instanceIconUrl({ ...base, settings: { driver: 'acp-registry', config: { agentId: '../kilo' } } }),
    ).toBeNull()
    expect(instanceIconUrl({ driver: 'claude', settings: undefined })).toBeNull()
  })
})

describe('advisory and status copy', () => {
  const item = (patch: Partial<Parameters<typeof advisoryPresentation>[0]> = {}) => ({
    displayName: 'Codex',
    enabled: true,
    updateAvailable: true,
    advisory: advisory(),
    ...patch,
  })

  it('describes an available update, with the manual reason when Watchtower cannot run it', () => {
    expect(advisoryPresentation(item())).toEqual({
      title: 'Update available',
      detail: 'Codex 1.0.0 can be updated to 1.1.0.',
      updateCommand: 'npm install -g thing@latest',
      canUpdate: true,
    })
    const manual = advisoryPresentation(
      item({ advisory: advisory({ canUpdate: false, manualReason: 'Installed by WinGet.' }) }),
    )
    expect(manual).toMatchObject({ canUpdate: false })
    expect(manual?.detail).toContain('Installed by WinGet.')
  })

  it('offers nothing while current and no one-click update for a disabled instance', () => {
    expect(advisoryPresentation(item({ updateAvailable: false }))).toBeNull()
    expect(advisoryPresentation(item({ advisory: null }))).toBeNull()
    expect(advisoryPresentation(item({ enabled: false }))?.canUpdate).toBe(false)
  })

  it('masks an email address inside an authentication label', () => {
    expect(maskEmail('jane@example.com')).toBe('j•••@e•••.com')
    expect(splitAuthEmail('Signed in as jane@example.com (Pro)')).toEqual({
      prefix: 'Signed in as ',
      email: 'jane@example.com',
      suffix: ' (Pro)',
    })
    expect(splitAuthEmail('ChatGPT Plus')).toBeNull()
  })

  it('writes versions the way they read beside a name', () => {
    expect(formatVersionLabel('1.2.3')).toBe('v1.2.3')
    expect(formatVersionLabel('agy_acp_server_20260101')).toBe('agy_acp_server_20260101')
    expect(formatVersionLabel(null)).toBeNull()
  })
})

describe('generated runtime form', () => {
  const field = (driver: Parameters<typeof harnessConfigFormFields>[0], key: string) => {
    const found = harnessConfigFormFields(driver).find(candidate => candidate.key === key)
    if (!found) throw new Error(`no ${key} field`)
    return found
  }

  it('renders the visible fields of a driver in order and keeps model preferences out of the form', () => {
    expect(
      harnessConfigFormFields('claude')
        .filter(candidate => !candidate.hidden)
        .map(candidate => candidate.key),
    ).toEqual(['binaryPath', 'homePath', 'launchArgs'])
    expect(
      harnessConfigFormFields('antigravity')
        .filter(candidate => !candidate.hidden)
        .map(candidate => candidate.key),
    ).toEqual(['authMethod', 'apiKey', 'gcpProject', 'gcpLocation', 'binaryPath'])
  })

  it('trims text and removes an emptied field', () => {
    const binary = field('codex', 'binaryPath')
    const set = commitConfigField({ launchArgs: ['--x'] }, binary, '  /bin/codex  ')
    expect(set).toEqual({ ok: true, config: { launchArgs: ['--x'], binaryPath: '/bin/codex' } })
    expect(commitConfigField({ binaryPath: '/bin/codex' }, binary, '   ')).toEqual({ ok: true, config: {} })
  })

  it('rejects a value the schema rejects instead of sending it', () => {
    const result = commitConfigField({}, field('codex', 'binaryPath'), 'a\0b')
    expect(result.ok).toBe(false)
    const args = commitConfigField({}, field('codex', 'launchArgs'), '--api-key=secret')
    expect(args).toMatchObject({ ok: false })
    expect(args.ok === false && args.message).toContain('credential')
  })

  it('stores arguments one per line and drops blank lines', () => {
    const launch = field('claude', 'launchArgs')
    expect(commitConfigField({}, launch, '--a\n\n--b')).toEqual({ ok: true, config: { launchArgs: ['--a', '--b'] } })
    expect(commitConfigField({ launchArgs: ['--a'] }, launch, '')).toEqual({ ok: true, config: {} })
  })

  it('keeps an explicit empty choice only when the field persists it', () => {
    const agent = field('acp-registry', 'agentId')
    expect(agent.clearWhenEmpty).toBe('persist')
    expect(commitConfigField({ agentId: 'kilo' }, agent, '')).toMatchObject({ ok: false })
    expect(commitConfigField({ agentId: 'kilo' }, agent, 'gemini')).toEqual({ ok: true, config: { agentId: 'gemini' } })
  })

  it('sends a typed secret as plaintext, keeps a stored one, clears an emptied one and never keeps plaintext', () => {
    const apiKey = field('antigravity', 'apiKey')
    expect(apiKey.secret).toBe(true)
    const typed = commitConfigField({ gcpProject: 'p' }, apiKey, 'k-123')
    expect(typed).toEqual({ ok: true, config: { gcpProject: 'p', apiKey: 'k-123' } })
    if (!typed.ok) throw new Error('unexpected')
    expect(redactSentSecrets('antigravity', typed.config)).toEqual({ gcpProject: 'p', apiKey: { redacted: true } })
    // Another field's edit sends the stored marker back, which keeps the stored value in main.
    const other = commitConfigField({ apiKey: { redacted: true } }, field('antigravity', 'gcpProject'), 'p2')
    expect(other).toEqual({ ok: true, config: { apiKey: { redacted: true }, gcpProject: 'p2' } })
    expect(commitConfigField({ apiKey: { redacted: true } }, apiKey, '')).toEqual({ ok: true, config: {} })
    expect(commitConfigField({}, apiKey, 'a\0b')).toMatchObject({ ok: false })
  })

  it('reads field values from the saved config', () => {
    const config = { launchArgs: ['--a', '--b'], apiKey: { redacted: true as const }, binaryPath: '/bin/x' }
    expect(configFieldText(config, field('claude', 'launchArgs'))).toBe('--a\n--b')
    expect(configFieldText(config, field('claude', 'binaryPath'))).toBe('/bin/x')
    expect(configFieldText(config, field('antigravity', 'apiKey'))).toBe('')
    expect(configSecretStored(config, field('antigravity', 'apiKey'))).toBe(true)
    expect(configSecretStored({}, field('antigravity', 'apiKey'))).toBe(false)
    expect(configFieldSwitch({}, field('claude', 'binaryPath'))).toBe(false)
  })

  it('writes a config back as the whole instance and leaves an empty one out', () => {
    const instance = { driver: 'claude' as const, displayName: 'Work', config: { binaryPath: '/old' } }
    expect(withInstanceConfig(instance, { binaryPath: '/new' })).toEqual({
      driver: 'claude',
      displayName: 'Work',
      config: { binaryPath: '/new' },
    })
    expect(withInstanceConfig(instance, {})).toEqual({ driver: 'claude', displayName: 'Work' })
  })
})

describe('update copy', () => {
  it('describes each update status with the fixed message when there is one', () => {
    expect(describeUpdateState(null, 'Codex')).toBeNull()
    const base = { startedAt: null, finishedAt: null, message: null, outputTail: null }
    expect(describeUpdateState({ ...base, status: 'running' }, 'Codex')).toBe('Updating Codex…')
    expect(describeUpdateState({ ...base, status: 'failed', message: 'Update failed.' }, 'Codex')).toBe(
      'Update failed.',
    )
    expect(describeUpdateState({ ...base, status: 'unchanged' }, 'Codex')).toBe('Codex is already up to date.')
  })

  it('formats the last check time', () => {
    const now = Date.parse('2026-11-24T12:00:00.000Z')
    expect(formatLastChecked(null, now)).toBe('Never checked')
    expect(formatLastChecked('2026-11-24T11:59:40.000Z', now)).toBe('Checked just now')
    expect(formatLastChecked('2026-11-24T11:57:00.000Z', now)).toBe('Checked 3 minutes ago')
    expect(formatLastChecked('2026-11-24T09:00:00.000Z', now)).toBe('Checked 3 hours ago')
    expect(formatLastChecked('2026-11-22T12:00:00.000Z', now)).toBe('Checked 2 days ago')
  })

  it('takes the newest check time across rows', () => {
    expect(latestCheckedAt(null)).toBeNull()
    const older = { ...maintenance('claude'), checkedAt: '2026-11-23T10:00:00.000Z' }
    expect(latestCheckedAt([older, maintenance('codex'), { ...maintenance('goose'), checkedAt: null }])).toBe(
      '2026-11-24T10:00:00.000Z',
    )
  })
})

describe('runtime validation', () => {
  it('accepts an empty or reasonable binary path and rejects NUL', () => {
    expect(binaryPathIssue('')).toBeNull()
    expect(binaryPathIssue('~/bin/claude')).toBeNull()
    expect(binaryPathIssue('bad\0path')).not.toBeNull()
  })

  it('rejects credential-looking launch arguments and ignores blank lines', () => {
    expect(launchArgsIssue(['--model', 'x', ''])).toBeNull()
    expect(launchArgsIssue(['--api-key=abc'])).not.toBeNull()
  })
})

describe('environment drafts', () => {
  const saved = [
    { name: 'PLAIN', sensitive: false as const, value: 'x' },
    { name: 'SECRET', sensitive: true as const, value: { redacted: true as const } },
  ]

  it('sends an untouched sensitive value back as redacted', () => {
    const result = environmentDraftsToInput(environmentToDrafts(saved))
    expect(result).toEqual({
      ok: true,
      environment: [
        { name: 'PLAIN', sensitive: false, value: 'x' },
        { name: 'SECRET', sensitive: true, value: { redacted: true } },
      ],
    })
    if (result.ok) expect(isEnvironmentUnchanged(result.environment, saved)).toBe(true)
  })

  it('sends a replaced sensitive value as plaintext', () => {
    const drafts = environmentToDrafts(saved).map(draft =>
      draft.name === 'SECRET' ? editEnvironmentDraftValue(draft, 'new') : draft,
    )
    const result = environmentDraftsToInput(drafts)
    expect(result.ok && result.environment[1]).toEqual({ name: 'SECRET', sensitive: true, value: 'new' })
    if (result.ok) expect(isEnvironmentUnchanged(result.environment, saved)).toBe(false)
  })

  it('requires the value again after renaming a stored secret or un-marking it', () => {
    const secret = environmentToDrafts(saved).find(draft => draft.name === 'SECRET')
    if (!secret) throw new Error('missing draft')
    const renamed = renameEnvironmentDraft(secret, 'OTHER')
    expect(environmentDraftsToInput([renamed])).toEqual({ ok: false, message: 'Enter a value for OTHER.' })
    const plain = setDraftSensitive(secret, false)
    expect(plain).toMatchObject({ sensitive: false, stored: false, value: '' })
  })

  it('validates names and duplicates, and skips blank rows', () => {
    const draft = (name: string, value = ''): ReturnType<typeof emptyEnvironmentDraft> => ({
      ...emptyEnvironmentDraft(name),
      name,
      value,
    })
    expect(environmentDraftsToInput([emptyEnvironmentDraft('a')])).toEqual({ ok: true, environment: [] })
    expect(environmentDraftsToInput([draft('1BAD')]).ok).toBe(false)
    expect(environmentDraftsToInput([draft('HAS-DASH')]).ok).toBe(false)
    expect(environmentDraftsToInput([draft('A'), draft('A')])).toMatchObject({ ok: false })
    expect(environmentDraftsToInput([{ ...emptyEnvironmentDraft('x'), value: 'v' }])).toEqual({
      ok: false,
      message: 'Every variable needs a name.',
    })
    expect(environmentDraftsToInput([draft('_OK_1', 'v')])).toMatchObject({ ok: true })
  })

  it('keeps unsaved rows when the stored view changes and the ids of saved ones', () => {
    const current = [
      { ...emptyEnvironmentDraft('row-a'), name: 'A', value: '1' },
      { ...emptyEnvironmentDraft('row-new'), name: 'NEW' },
    ]
    const next = reconcileEnvironmentDrafts(current, [{ name: 'A', sensitive: false, value: '1' }])
    expect(next.map(draft => [draft.id, draft.name])).toEqual([
      ['row-a', 'A'],
      ['row-new', 'NEW'],
    ])
  })
})

describe('models', () => {
  const discovered = [
    { id: 'a', label: 'Model A' },
    { id: 'b', label: 'Model B' },
    { id: 'c', label: 'Model C' },
  ]
  const preferences = { hidden: [], favorites: [], order: [], customModels: [] }

  it('lists discovered models then custom ones in discovery order', () => {
    const list = buildModelList({
      discovered,
      preferences: { ...preferences, customModels: [{ slug: 'x', name: 'Mine' }] },
    })
    expect(list.rows.map(entry => entry.slug)).toEqual(['a', 'b', 'c', 'x'])
    expect(list.rows[3]).toMatchObject({ isCustom: true, name: 'Mine', hidden: false })
  })

  it('orders by the saved order and groups favourites first and hidden last', () => {
    const list = buildModelList({
      discovered,
      preferences: { ...preferences, order: ['c', 'a'], favorites: ['b'], hidden: ['c'] },
    })
    expect(list.rows.map(entry => [entry.slug, entry.group])).toEqual([
      ['b', 'favorite'],
      ['a', 'visible'],
      ['c', 'hidden'],
    ])
  })

  it('never hides custom models and lists favourites the Harness no longer reports', () => {
    const list = buildModelList({
      discovered,
      preferences: { ...preferences, hidden: ['x'], customModels: [{ slug: 'x' }], favorites: ['gone'] },
    })
    expect(list.rows.find(entry => entry.slug === 'x')?.hidden).toBe(false)
    expect(list.rows.find(entry => entry.slug === 'gone')).toMatchObject({ unreported: true, favorite: true })
  })

  it('moves a model within its group and updates the full order', () => {
    const list = buildModelList({ discovered, preferences: { ...preferences, favorites: ['c'] } })
    expect(list.rows.map(entry => entry.slug)).toEqual(['c', 'a', 'b'])
    expect(moveModel(list, 'b', -1)).toEqual(['b', 'a', 'c'])
    expect(moveModel(list, 'c', 1)).toEqual(list.baseOrder)
    expect(list.rows.find(entry => entry.slug === 'a')).toMatchObject({ canMoveUp: false, canMoveDown: true })
  })

  it('filters by name or slug and counts what is shown', () => {
    const list = buildModelList({ discovered, preferences: { ...preferences, hidden: ['b'], favorites: ['a'] } })
    expect(filterModelRows(list.rows, ' model b ').map(entry => entry.slug)).toEqual(['b'])
    expect(filterModelRows(list.rows, '').length).toBe(3)
    const counts = modelCounts(list)
    expect(counts).toEqual({ total: 3, shown: 2, hidden: 1, favorites: 1, custom: 0 })
    expect(modelCountsLabel(counts)).toBe('2 of 3 shown, 1 favorite')
  })

  it('hides or shows every discovered model without touching custom or other hidden slugs', () => {
    const list = buildModelList({ discovered, preferences: { ...preferences, customModels: [{ slug: 'x' }] } })
    expect(nextHiddenForBulk(list, ['other'], true).sort()).toEqual(['a', 'b', 'c', 'other'])
    expect(nextHiddenForBulk(list, ['a', 'b', 'other'], false)).toEqual(['other'])
  })

  it('orders unlisted items after listed ones, stably', () => {
    expect(applyModelOrder([{ slug: 'a' }, { slug: 'b' }, { slug: 'c' }], ['c']).map(item => item.slug)).toEqual([
      'c',
      'a',
      'b',
    ])
    expect(toggleSlug(['a'], 'b', true)).toEqual(['a', 'b'])
    expect(toggleSlug(['a', 'b'], 'a', false)).toEqual(['b'])
  })

  it('validates custom model slugs and rejects duplicates', () => {
    const taken = new Set(['a', 'x'])
    expect(checkCustomModel({ slug: ' ', name: '' }, taken, null)).toMatchObject({ ok: false })
    expect(checkCustomModel({ slug: 'a', name: '' }, taken, null)).toEqual({
      ok: false,
      message: '"a" is already in the list.',
    })
    expect(checkCustomModel({ slug: 'x', name: 'X' }, taken, 'x')).toEqual({
      ok: true,
      model: { slug: 'x', name: 'X' },
    })
    expect(checkCustomModel({ slug: 'new', name: 'new' }, taken, null)).toEqual({ ok: true, model: { slug: 'new' } })
    expect(checkCustomModel({ slug: 'a\0b', name: '' }, taken, null)).toMatchObject({ ok: false })
  })
})

describe('ACP Registry icon URLs', () => {
  it('accepts only credential-free https URLs on the registry CDN', () => {
    const ok = 'https://cdn.agentclientprotocol.com/registry/v1/latest/kilo.svg'
    expect(resolveAcpRegistryIconUrl(ok)).toBe(ok)
    for (const bad of [
      'http://cdn.agentclientprotocol.com/icon.svg',
      'https://cdn.agentclientprotocol.com.evil.example/icon.svg',
      'https://user@cdn.agentclientprotocol.com/icon.svg',
      'https://cdn.agentclientprotocol.com:8443/icon.svg',
      'https://example.com/icon.svg',
      'javascript:alert(1)',
      'not a url',
      '',
      null,
      undefined,
    ])
      expect(resolveAcpRegistryIconUrl(bad)).toBeNull()
  })

  it('derives the icon of an agent id and rejects ids that could escape the path', () => {
    expect(acpRegistryIconUrlForAgent('gemini')).toBe(
      'https://cdn.agentclientprotocol.com/registry/v1/latest/gemini.svg',
    )
    expect(acpRegistryIconUrlForAgent('../gemini')).toBeNull()
    expect(acpRegistryIconUrlForAgent('Gemini')).toBeNull()
    expect(acpRegistryIconUrlForAgent(null)).toBeNull()
  })
})

describe('colour conversion', () => {
  it('round-trips hex through hue, saturation and value', () => {
    for (const hex of ['#ef4444', '#3b82f6', '#22c55e', '#000000', '#ffffff', '#808080'])
      expect(hsvToHex(...hsvTuple(hex))).toBe(hex)
    expect(hexToHsv('#ff0000')).toEqual({ h: 0, s: 1, v: 1 })
    expect(hexToHsv('nope')).toEqual({ h: 0, s: 0, v: 0 })
    expect(isHexColor('#a1B2c3')).toBe(true)
    expect(isHexColor('#abc')).toBe(false)
  })
})

function hsvTuple(hex: string): [number, number, number] {
  const { h, s, v } = hexToHsv(hex)
  return [h, s, v]
}

describe('visibleHarnessInstances', () => {
  const none = { focusId: null, managedRuntimeDrivers: new Set<'antigravity'>() }
  const shown = (
    input: Partial<Parameters<typeof mergeHarnessInstances>[0]>,
    visibility: Parameters<typeof visibleHarnessInstances>[1] = none,
  ) =>
    visibleHarnessInstances(
      mergeHarnessInstances({ settings: settings(), rows: [], maintenance: null, ...input }),
      visibility,
    ).map(item => item.instanceId)

  it('marks an instance as detected when the lifecycle probe has a row for it', () => {
    const items = mergeHarnessInstances({ settings: settings(), rows: [row('claude')], maintenance: null })
    expect(items.find(item => item.instanceId === 'claude')?.detected).toBe(true)
    expect(items.find(item => item.instanceId === 'codex')?.detected).toBe(false)
  })

  it('lists only the harnesses found on this machine when nothing is configured', () => {
    expect(shown({ rows: [row('claude'), row('codex')] })).toEqual(['claude', 'codex'])
    expect(shown({ rows: [] })).toEqual([])
  })

  it('never lists an undetected, unconfigured default', () => {
    const ids = shown({ rows: [row('claude')] })
    for (const kind of ['gemini', 'goose', 'grok', 'antigravity']) expect(ids).not.toContain(kind)
  })

  it('lists stored instances, extra ones included, whether or not they are detected', () => {
    const ids = shown({
      settings: settings({
        claude_work: { driver: 'claude', displayName: 'Work Claude' },
        goose: { driver: 'goose', enabled: false, displayName: 'Old Goose' },
      }),
      rows: [],
    })
    expect(ids).toEqual(['goose', 'claude_work'])
  })

  it('hides a default that was only switched off and is not on this machine', () => {
    const toggledOff = settings({
      grok: { driver: 'grok', enabled: false },
      gemini: { driver: 'gemini', enabled: false },
      claude_off: { driver: 'claude', enabled: false },
    })
    // Main lists disabled instances without probing them: no executable means the harness was not found.
    const rows = [
      row('claude'),
      row('grok', { status: 'disabled', binaryPath: undefined, version: undefined }),
      row('gemini', { status: 'disabled', binaryPath: undefined, version: undefined }),
      row('claude_off', { kind: 'claude', status: 'disabled', binaryPath: undefined }),
    ]
    // An extra instance is the user's own creation, so switching it off never hides it.
    expect(shown({ settings: toggledOff, rows })).toEqual(['claude', 'claude_off'])
    // Before the first rows arrive nothing counts as detected, so the noise stays out of the list.
    expect(shown({ settings: toggledOff, rows: null })).toEqual(['claude_off'])
  })

  it('keeps a switched-off default listed when it is on this machine', () => {
    const ids = shown({
      settings: settings({ gemini: { driver: 'gemini', enabled: false } }),
      rows: [row('gemini', { status: 'disabled', binaryPath: '/bin/gemini' })],
    })
    expect(ids).toEqual(['gemini'])
    const gemini = mergeHarnessInstances({
      settings: settings({ gemini: { driver: 'gemini', enabled: false } }),
      rows: [row('gemini', { status: 'disabled', binaryPath: '/bin/gemini' })],
      maintenance: null,
    }).find(item => item.instanceId === 'gemini')
    // Disabled, it runs nothing: the executable it would use is not shown as the one in use.
    expect(gemini).toMatchObject({ detected: true, tone: 'disabled', binaryPath: null })
  })

  it('keeps an undetected default listed while it carries real configuration', () => {
    const ids = shown({
      settings: settings({
        goose: { driver: 'goose', enabled: false, accentColor: '#22c55e' },
        grok: { driver: 'grok', enabled: false, config: { binaryPath: '/opt/grok' } },
        qwen: {
          driver: 'qwen',
          enabled: false,
          environment: [{ name: 'QWEN_FLAG', sensitive: false, value: 'on' }],
        },
        kimi: { driver: 'kimi', enabled: false, displayName: 'Kimi' },
        cline: { driver: 'cline', enabled: false, environment: [], config: {} },
      }),
      rows: [],
    })
    expect(ids).toEqual(['grok', 'goose', 'qwen', 'kimi'])
  })

  it('tells a switched-off default apart from a configured one', () => {
    const item = (instance: NonNullable<Parameters<typeof isToggledOffDefault>[0]['settings']>, isDefault = true) =>
      isToggledOffDefault({ isDefault, settings: instance })
    expect(item({ driver: 'gemini', enabled: false })).toBe(true)
    expect(item({ driver: 'gemini', enabled: false, environment: [], config: {} })).toBe(true)
    expect(item({ driver: 'gemini' })).toBe(false)
    expect(item({ driver: 'gemini', enabled: true })).toBe(false)
    expect(item({ driver: 'gemini', enabled: false, displayName: 'Gemini' })).toBe(false)
    expect(item({ driver: 'gemini', enabled: false, config: { binaryPath: '/bin/gemini' } })).toBe(false)
    expect(item({ driver: 'claude', enabled: false }, false)).toBe(false)
    expect(isToggledOffDefault({ isDefault: true, settings: undefined })).toBe(false)
  })

  it('lists the detected harnesses once the first lifecycle rows arrive', () => {
    const configured = settings({ codex: { driver: 'codex', config: { favoriteModels: ['gpt'] } } })
    expect(shown({ settings: configured, rows: null })).toEqual(['codex'])
    expect(shown({ settings: configured, rows: [row('claude'), row('codex'), row('opencode')] })).toEqual([
      'claude',
      'codex',
      'opencode',
    ])
  })

  it('lists a detected default that the user disabled, because it is stored', () => {
    const ids = shown({ settings: settings({ claude: { driver: 'claude', enabled: false } }), rows: [row('claude')] })
    expect(ids).toEqual(['claude'])
  })

  it('lists Antigravity once it is configured, enabled or has its managed runtime installed', () => {
    expect(shown({ rows: [row('antigravity')] })).not.toContain('antigravity')
    expect(
      shown({ settings: settings({ antigravity: { driver: 'antigravity', enabled: true } }), rows: [] }),
    ).toContain('antigravity')
    expect(
      shown({ rows: [] }, { focusId: null, managedRuntimeDrivers: new Set<'antigravity'>(['antigravity']) }),
    ).toEqual(['antigravity'])
  })

  it('lists the deep-link target even when it is not set up', () => {
    expect(shown({ rows: [] }, { ...none, focusId: 'gemini' })).toEqual(['gemini'])
    expect(shown({ rows: [row('claude')] }, { ...none, focusId: 'gemini' })).toEqual(['claude', 'gemini'])
  })

  it('keeps the given order', () => {
    expect(shown({ rows: [row('codex'), row('claude')] })).toEqual(['claude', 'codex'])
  })
})
