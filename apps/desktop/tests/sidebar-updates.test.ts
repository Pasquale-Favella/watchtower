import type { CoachHarnessRow } from '@watchtower/shared/schemas/agents'
import {
  type HarnessMaintenanceRow,
  harnessMaintenanceRowSchema,
  type HarnessVersionAdvisory,
} from '@watchtower/shared/schemas/harness-maintenance'
import type { HarnessSettingsView } from '@watchtower/shared/schemas/harness-settings'
import type { UpdateStatus } from '@watchtower/shared/schemas/updates'
import * as Schema from 'effect/Schema'
import { describe, expect, it } from 'vitest'

import { mergeHarnessEntries } from '@/renderer/features/harnesses/harness-state.js'
import { resolveHarnessUpdateNotice } from '@/renderer/features/updates/harness-update-notice.js'
import { formatAppLastChecked, formatReleaseDate, releaseNotesView } from '@/renderer/features/updates/release-notes.js'
import { resolveUpdateButton, type UpdateButtonInput } from '@/renderer/features/updates/update-button.js'
import {
  buildUpdatePlan,
  confirmLabel,
  countdownSeconds,
  defaultSelection,
  everythingSummary,
  isRunActive,
  isRunPendingRestart,
  reconcileSelection,
  startRun,
  toggleKind,
  type UpdateEverythingPlan,
} from '@/renderer/features/updates/update-everything.js'

function status(phase: UpdateStatus['phase'] = 'idle', patch: Partial<UpdateStatus> = {}): UpdateStatus {
  const updateAvailable = ['available', 'downloading', 'ready', 'installing'].includes(phase)
  return {
    revision: 1,
    phase,
    currentVersion: '0.2.6',
    latestVersion: updateAvailable ? '0.3.0' : null,
    updateAvailable,
    tag: updateAvailable ? 'v0.3.0' : null,
    installSupported: phase !== 'unsupported',
    progress: phase === 'downloading' ? 42.6 : null,
    message: null,
    releaseName: null,
    releaseNotes: null,
    releaseDate: null,
    checkedAt: null,
    ...patch,
  }
}

const emptyPlan: UpdateEverythingPlan = { app: null, harnesses: [], manual: [] }
const harnessItem = (kind: 'claude' | 'codex' = 'claude') => ({
  kind,
  name: kind === 'claude' ? 'Claude Code' : 'Codex',
  currentVersion: '1.0.0',
  latestVersion: '1.1.0',
  command: 'npm install -g thing@latest',
  manualReason: null,
})

function input(patch: Partial<UpdateButtonInput> = {}): UpdateButtonInput {
  return {
    status: status('idle'),
    activity: null,
    requestError: null,
    loadFailed: false,
    harnessChecking: false,
    plan: emptyPlan,
    run: null,
    ...patch,
  }
}

const lifecycleRow = (kind: string): CoachHarnessRow => ({
  instanceId: kind,
  kind,
  displayName: kind,
  status: 'ready',
  auth: { status: 'configured' },
  version: '1.0.0',
  binaryPath: `/bin/${kind}`,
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
  updateState: HarnessMaintenanceRow['updateState'] = null,
): HarnessMaintenanceRow => ({
  instanceId: kind,
  driver: kind,
  advisory: advisory(patch),
  updateState,
  checkedAt: '2026-11-24T10:00:00.000Z',
})

const settings: HarnessSettingsView = { automaticUpdateChecks: true, encryptionAvailable: true, instances: {} }

describe('resolveUpdateButton', () => {
  it('runs a manual check from idle and current', () => {
    for (const phase of ['idle', 'current'] as const) {
      const view = resolveUpdateButton(input({ status: status(phase) }))
      expect(view).toMatchObject({ icon: 'idle', action: 'check', disabled: false, title: 'Check for updates' })
    }
  })

  it('spins and ignores clicks while the app or the harnesses are being checked', () => {
    expect(resolveUpdateButton(input({ activity: 'check' }))).toMatchObject({ icon: 'checking', disabled: true })
    expect(resolveUpdateButton(input({ status: status('checking') }))).toMatchObject({
      icon: 'checking',
      disabled: true,
    })
    expect(resolveUpdateButton(input({ harnessChecking: true }))).toMatchObject({
      icon: 'checking',
      action: 'none',
      disabled: true,
    })
  })

  it('downloads an available app update and shows the badge state', () => {
    const view = resolveUpdateButton(input({ status: status('available') }))
    expect(view).toMatchObject({
      icon: 'available',
      action: 'download',
      appUpdate: true,
      title: 'Update available: 0.3.0',
    })
  })

  it('explains a failed download and retries it with one click', () => {
    const view = resolveUpdateButton(input({ status: status('available', { message: 'The download failed.' }) }))
    expect(view).toMatchObject({ action: 'download', detail: 'The download failed.', offerReleasePage: true })
  })

  it('points to the release page when the build can only check', () => {
    const checkOnly = { installSupported: false }
    const offer = status('available', { ...checkOnly, message: 'Use the release page.' })
    expect(resolveUpdateButton(input({ status: offer }))).toMatchObject({
      icon: 'available',
      action: 'check',
      detail: 'Use the release page.',
      appUpdate: true,
      offerReleasePage: true,
    })
    expect(resolveUpdateButton(input({ status: status('current', checkOnly) })).detail).toContain('up to date')
  })

  it('shows download progress and ignores clicks while downloading', () => {
    const view = resolveUpdateButton(input({ status: status('downloading') }))
    expect(view).toMatchObject({ icon: 'downloading', action: 'none', disabled: true, progress: 42.6 })
    expect(view.title).toBe('Downloading update… 42%')
    expect(resolveUpdateButton(input({ status: status('available'), activity: 'download' })).icon).toBe('downloading')
  })

  it('offers a confirmed restart once the update is ready', () => {
    expect(resolveUpdateButton(input({ status: status('ready') }))).toMatchObject({
      icon: 'downloaded',
      action: 'install',
      title: 'Restart to update',
    })
    expect(resolveUpdateButton(input({ status: status('installing') }))).toMatchObject({
      disabled: true,
      action: 'none',
    })
  })

  it('explains errors and retries the check', () => {
    const view = resolveUpdateButton(input({ status: status('error', { message: 'Network down' }) }))
    expect(view).toMatchObject({ icon: 'error', action: 'check', detail: 'Network down', offerReleasePage: true })
    const failed = resolveUpdateButton(input({ requestError: 'The update request failed.' }))
    expect(failed).toMatchObject({ icon: 'error', detail: 'The update request failed.' })
  })

  it('offers the release page when automatic updates are unsupported but still checks harnesses', () => {
    const view = resolveUpdateButton(input({ status: status('unsupported') }))
    expect(view).toMatchObject({ action: 'check', offerReleasePage: true, disabled: false })
    expect(view.detail).toContain('not available')
  })

  it('combines app and harness updates into Update everything', () => {
    const plan: UpdateEverythingPlan = {
      app: { version: '0.3.0', phase: 'available' },
      harnesses: [harnessItem('claude'), harnessItem('codex')],
      manual: [],
    }
    const view = resolveUpdateButton(input({ status: status('available'), plan }))
    expect(view).toMatchObject({
      icon: 'everything',
      action: 'everything',
      title: 'Update everything',
      detail: 'Update Watchtower 0.3.0 and 2 harnesses',
    })
  })

  it('shows harness-only updates as Update everything and keeps downloads on top', () => {
    const plan: UpdateEverythingPlan = { app: null, harnesses: [harnessItem()], manual: [] }
    expect(resolveUpdateButton(input({ plan })).action).toBe('everything')
    expect(resolveUpdateButton(input({ plan, status: status('downloading') })).icon).toBe('downloading')
  })

  it('is busy while an Update everything run is working, and offers the restart afterwards', () => {
    const plan: UpdateEverythingPlan = {
      app: { version: '0.3.0', phase: 'available' },
      harnesses: [harnessItem()],
      manual: [],
    }
    const run = startRun(defaultSelection(plan), plan)
    expect(resolveUpdateButton(input({ plan, run }))).toMatchObject({ icon: 'working', disabled: true, action: 'none' })
    const waiting = { ...run, phase: 'postponed' as const }
    expect(resolveUpdateButton(input({ status: status('ready'), plan: emptyPlan, run: waiting }))).toMatchObject({
      action: 'install',
      icon: 'downloaded',
    })
  })

  it('is disabled with a message while the status has not loaded', () => {
    expect(resolveUpdateButton(input({ status: null }))).toMatchObject({ action: 'none', disabled: true })
    expect(resolveUpdateButton(input({ status: null, loadFailed: true })).title).toBe('Unable to read update status')
  })
})

describe('buildUpdatePlan', () => {
  const entries = (rows: HarnessMaintenanceRow[]) =>
    mergeHarnessEntries({
      settings,
      rows: ['claude', 'codex', 'gemini'].map(lifecycleRow),
      maintenance: rows,
    })

  it('splits one-click and manual harness updates and carries the app step', () => {
    const plan = buildUpdatePlan(
      status('available'),
      entries([
        maintenance('claude'),
        maintenance('codex', { canUpdate: false, ownership: 'manual', manualReason: 'Installed with WinGet.' }),
        maintenance('gemini', { status: 'current' }),
      ]),
    )
    expect(plan.app).toEqual({ version: '0.3.0', phase: 'available' })
    expect(plan.harnesses.map(item => item.kind)).toEqual(['claude'])
    expect(plan.harnesses[0]).toMatchObject({ currentVersion: '1.0.0', latestVersion: '1.1.0', manualReason: null })
    expect(plan.manual).toEqual([
      expect.objectContaining({
        kind: 'codex',
        manualReason: 'Installed with WinGet.',
        command: 'npm install -g thing@latest',
      }),
    ])
  })

  it('leaves out harnesses already updating, disabled or not detected', () => {
    const updating = maintenance(
      'claude',
      {},
      { status: 'running', startedAt: null, finishedAt: null, message: null, outputTail: null },
    )
    const plan = buildUpdatePlan(
      status('current'),
      entries([updating, maintenance('grok' as 'claude'), maintenance('codex')]),
    )
    expect(plan.harnesses.map(item => item.kind)).toEqual(['codex'])
    expect(plan.app).toBeNull()
  })

  it('omits the app when installs are unsupported and keeps it while it downloads', () => {
    expect(buildUpdatePlan(status('unsupported'), []).app).toBeNull()
    expect(buildUpdatePlan(status('available', { installSupported: false }), []).app).toBeNull()
    expect(buildUpdatePlan(status('downloading'), []).app).toEqual({ version: '0.3.0', phase: 'downloading' })
    expect(buildUpdatePlan(status('ready'), []).app).toEqual({ version: '0.3.0', phase: 'ready' })
  })
})

describe('update selection and run', () => {
  const plan: UpdateEverythingPlan = {
    app: { version: '0.3.0', phase: 'available' },
    harnesses: [harnessItem('claude'), harnessItem('codex')],
    manual: [],
  }

  it('selects everything by default and toggles harnesses', () => {
    const selection = defaultSelection(plan)
    expect(selection).toEqual({ app: true, kinds: ['claude', 'codex'] })
    expect(confirmLabel(selection)).toBe('Update 3')
    const without = toggleKind(selection, 'claude')
    expect(without.kinds).toEqual(['codex'])
    expect(toggleKind(without, 'claude').kinds).toEqual(['codex', 'claude'])
    expect(confirmLabel({ app: false, kinds: [] })).toBe('Update')
  })

  it('drops selections the plan no longer offers', () => {
    const next = reconcileSelection(defaultSelection(plan), {
      app: null,
      harnesses: [harnessItem('codex')],
      manual: [],
    })
    expect(next).toEqual({ app: false, kinds: ['codex'] })
  })

  it('summarises the plan and tracks run phases', () => {
    expect(everythingSummary(plan)).toBe('Update Watchtower 0.3.0 and 2 harnesses')
    expect(everythingSummary({ app: null, harnesses: [harnessItem('codex')], manual: [] })).toBe('Update Codex')
    const run = startRun(defaultSelection(plan), plan)
    expect(run).toMatchObject({ phase: 'harnesses', includeApp: true, appVersion: '0.3.0' })
    expect(startRun({ app: true, kinds: [] }, plan).phase).toBe('downloading')
    expect(isRunActive(run)).toBe(true)
    expect(isRunPendingRestart(run)).toBe(false)
    expect(isRunPendingRestart({ ...run, phase: 'countdown' })).toBe(true)
    expect(isRunActive({ ...run, phase: 'done' })).toBe(false)
    expect(countdownSeconds(10_000, 7_500)).toBe(3)
    expect(countdownSeconds(null, 0)).toBe(0)
  })
})

describe('resolveHarnessUpdateNotice', () => {
  const launch = Date.parse('2026-11-25T08:00:00.000Z')
  const options = { visibleAfter: launch, dismissedKeys: new Set<string>() }
  const state = (
    status: 'queued' | 'running' | 'succeeded' | 'failed' | 'unchanged',
    finishedAt: string | null = null,
    message: string | null = null,
  ) => ({ status, startedAt: '2026-11-25T08:30:00.000Z', finishedAt, message, outputTail: null })

  it('shows progress while an update is queued or running', () => {
    const view = resolveHarnessUpdateNotice([maintenance('claude', {}, state('running'))], {}, options)
    expect(view).toMatchObject({ tone: 'loading', title: 'Updating Claude Code', kind: 'claude', dismissible: false })
    expect(resolveHarnessUpdateNotice([maintenance('claude', {}, state('queued'))], {}, options)?.title).toBe(
      'Waiting to update Claude Code',
    )
    const two = resolveHarnessUpdateNotice(
      [maintenance('claude', {}, state('running')), maintenance('codex', {}, state('queued'))],
      {},
      options,
    )
    expect(two?.title).toBe('Updating 2 harnesses')
  })

  it('reports success with the new version and auto-dismisses', () => {
    const row = maintenance(
      'claude',
      { status: 'current', currentVersion: '2.0.0' },
      state('succeeded', '2026-11-25T09:00:00.000Z'),
    )
    const view = resolveHarnessUpdateNotice([row], { claude: 'Claude' }, options)
    expect(view).toMatchObject({
      tone: 'success',
      title: 'Updated Claude to 2.0.0',
      dismissAfterMs: 6000,
      dismissible: false,
    })
  })

  it('names a row after its instance when the row carries a display name', () => {
    const row = { ...maintenance('claude', {}, state('running')), displayName: 'Claude Work' }
    expect(resolveHarnessUpdateNotice([row], { claude: 'Claude Code' }, options)?.title).toBe('Updating Claude Work')
  })

  it('decodes maintenance rows with and without a display name', () => {
    const row = maintenance('claude', {}, state('running'))
    const decode = Schema.decodeUnknownSync(harnessMaintenanceRowSchema)
    expect(decode(JSON.parse(JSON.stringify({ ...row, displayName: 'Claude Work' }))).displayName).toBe('Claude Work')
    expect(decode(JSON.parse(JSON.stringify(row))).displayName).toBeUndefined()
  })

  it('keeps failures until dismissed and opens that harness', () => {
    const row = maintenance('codex', {}, state('failed', '2026-11-25T09:00:00.000Z', 'npm exited with code 1'))
    const view = resolveHarnessUpdateNotice([row], {}, options)
    expect(view).toMatchObject({
      tone: 'error',
      title: 'Could not update Codex',
      description: 'npm exited with code 1',
      kind: 'codex',
      dismissible: true,
      dismissAfterMs: null,
    })
    const dismissed = resolveHarnessUpdateNotice([row], {}, { ...options, dismissedKeys: new Set(view?.dismissKeys) })
    expect(dismissed).toBeNull()
  })

  it('hides results that finished before the app launched', () => {
    const stale = maintenance('claude', {}, state('failed', '2026-11-25T07:00:00.000Z', 'old failure'))
    expect(resolveHarnessUpdateNotice([stale], {}, options)).toBeNull()
    expect(resolveHarnessUpdateNotice(null, {}, options)).toBeNull()
  })

  it('warns when an unchanged update still looks outdated and ignores a clean no-op', () => {
    const behind = maintenance('claude', {}, state('unchanged', '2026-11-25T09:00:00.000Z'))
    expect(resolveHarnessUpdateNotice([behind], {}, options)).toMatchObject({ tone: 'warning', dismissible: true })
    const current = maintenance('claude', { status: 'current' }, state('unchanged', '2026-11-25T09:00:00.000Z'))
    expect(resolveHarnessUpdateNotice([current], {}, options)).toBeNull()
  })

  it('prefers the newest finished result', () => {
    const ok = maintenance('claude', { status: 'current' }, state('succeeded', '2026-11-25T09:05:00.000Z'))
    const bad = maintenance('codex', {}, state('failed', '2026-11-25T09:00:00.000Z', 'failed'))
    expect(resolveHarnessUpdateNotice([bad, ok], {}, options)?.tone).toBe('success')
  })
})

describe('release notes', () => {
  it('builds the view from the update status', () => {
    const view = releaseNotesView(
      status('available', {
        releaseName: 'Spring release',
        releaseNotes: '## Highlights\n- Faster scans',
        releaseDate: '2026-11-20T10:00:00.000Z',
      }),
    )
    expect(view).toEqual({
      title: 'Spring release',
      version: '0.3.0',
      dateLabel: 'Nov 20, 2026',
      body: '## Highlights\n- Faster scans',
      url: 'https://github.com/Pasquale-Favella/watchtower/releases/tag/v0.3.0',
    })
  })

  it('has nothing to show without a newer release or without notes', () => {
    expect(releaseNotesView(null)).toBeNull()
    expect(releaseNotesView(status('current', { releaseNotes: 'old notes' }))).toBeNull()
    expect(releaseNotesView(status('available', { releaseNotes: '  \n ' }))).toBeNull()
    expect(releaseNotesView(status('available', { releaseNotes: 'Notes' }))?.title).toBe('Watchtower 0.3.0')
  })

  it('formats dates and last-checked text', () => {
    expect(formatReleaseDate(null)).toBeNull()
    expect(formatReleaseDate('not a date')).toBeNull()
    const now = Date.parse('2026-11-25T12:00:00.000Z')
    expect(formatAppLastChecked(null, now)).toBeNull()
    expect(formatAppLastChecked('2026-11-25T11:59:40.000Z', now)).toBe('Last checked just now')
    expect(formatAppLastChecked('2026-11-25T11:15:00.000Z', now)).toBe('Last checked 45 minutes ago')
    expect(formatAppLastChecked('2026-11-25T10:00:00.000Z', now)).toBe('Last checked 2 hours ago')
    expect(formatAppLastChecked('2026-11-23T12:00:00.000Z', now)).toBe('Last checked 2 days ago')
  })
})
