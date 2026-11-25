import * as Schema from 'effect/Schema'
import { describe, expect, it } from 'vitest'

import { harnessSpecs } from '../src/infrastructure/agent-harnesses/harnesses/index.js'
import { harnessMaintenanceRowSchema } from '../src/shared/schemas/harness-maintenance.js'
import {
  decodeHarnessSettingsFile,
  HARNESS_KINDS,
  harnessSettingsMutationSchema,
  harnessSettingsViewSchema,
  listHarnessInstances,
  type StoredHarnessSettings,
  toHarnessSettingsView,
} from '../src/shared/schemas/harness-settings.js'
import { updateStatusSchema } from '../src/shared/schemas/updates.js'

const decodePatch = Schema.decodeUnknownSync(harnessSettingsMutationSchema)

describe('harness settings contract', () => {
  it('lists exactly the registered Harness kinds', () => {
    expect([...HARNESS_KINDS].sort()).toEqual(harnessSpecs.map(spec => spec.kind).sort())
  })

  it('accepts each patch and rejects unsafe runtime and environment input', () => {
    expect(decodePatch({ _tag: 'set-enabled', instanceId: 'codex', enabled: false })).toEqual({
      _tag: 'set-enabled',
      instanceId: 'codex',
      enabled: false,
    })
    expect(
      decodePatch({ _tag: 'set-runtime', instanceId: 'claude', binaryPath: '~/bin/claude', launchArgs: ['--verbose'] }),
    ).toMatchObject({ binaryPath: '~/bin/claude' })
    expect(decodePatch({ _tag: 'set-automatic-update-checks', enabled: false })).toBeTruthy()
    expect(decodePatch({ _tag: 'remove', instanceId: 'pi' })).toEqual({ _tag: 'remove', instanceId: 'pi' })
    expect(
      decodePatch({
        _tag: 'set-environment',
        instanceId: 'codex',
        environment: [
          { name: 'HTTPS_PROXY', sensitive: false, value: 'http://proxy' },
          { name: 'OPENAI_API_KEY', sensitive: true, value: 'sk-test' },
          { name: 'KEPT', sensitive: true, value: { redacted: true } },
        ],
      }),
    ).toBeTruthy()

    const rejected = [
      { _tag: 'set-runtime', instanceId: 'claude', binaryPath: null, launchArgs: ['--api-key=abc'] },
      { _tag: 'set-runtime', instanceId: 'claude', binaryPath: 'a\0b', launchArgs: null },
      { _tag: 'set-identity', instanceId: 'claude', displayName: 'Claude', accentColor: 'red' },
      { _tag: 'set-enabled', instanceId: '1-not-an-id', enabled: true },
      { _tag: 'create', instanceId: 'x'.repeat(65), instance: { driver: 'codex' } },
      { _tag: 'create', instanceId: 'codex_work', instance: { driver: 'not-a-driver' } },
      { _tag: 'upsert', instanceId: 'ag', instance: { driver: 'antigravity', config: { authMethod: 'password' } } },
      { _tag: 'upsert', instanceId: 'acp', instance: { driver: 'acp-registry', config: { agentId: 'Bad Id' } } },
      { _tag: 'set-environment', instanceId: 'codex', environment: [{ name: '1BAD', sensitive: false, value: 'x' }] },
      {
        _tag: 'set-environment',
        instanceId: 'codex',
        environment: [
          { name: 'A', sensitive: false, value: 'x' },
          { name: 'A', sensitive: false, value: 'y' },
        ],
      },
      // A plain variable may never carry the redaction marker.
      {
        _tag: 'set-environment',
        instanceId: 'codex',
        environment: [{ name: 'A', sensitive: false, value: { redacted: true } }],
      },
      { _tag: 'set-model-preferences', instanceId: 'codex', hidden: ['a', 'a'], favorites: [], order: [] },
    ]
    for (const patch of rejected) expect(() => decodePatch(patch), JSON.stringify(patch)).toThrow()
  })

  it('accepts instance mutations with per-driver config and secrets', () => {
    expect(
      decodePatch({
        _tag: 'create',
        instanceId: 'antigravity_work',
        instance: {
          driver: 'antigravity',
          displayName: 'Work',
          enabled: true,
          config: { authMethod: 'gemini-api-key', apiKey: 'AIza-secret', gcpLocation: 'us-central1' },
        },
      }),
    ).toMatchObject({ instance: { config: { apiKey: 'AIza-secret' } } })
    expect(
      decodePatch({
        _tag: 'upsert',
        instanceId: 'local_agent',
        instance: {
          driver: 'acp-registry',
          config: { source: 'local', commandPath: '/usr/local/bin/agent', commandArgs: ['--acp'] },
        },
      }),
    ).toBeTruthy()
    expect(
      decodePatch({
        _tag: 'upsert',
        instanceId: 'ag',
        instance: { driver: 'antigravity', config: { apiKey: { redacted: true } } },
      }),
    ).toBeTruthy()
  })

  it('migrates a version 1 file into default instances without losing data', () => {
    const decoded = decodeHarnessSettingsFile({
      version: 1,
      automaticUpdateChecks: 'nope',
      extra: true,
      harnesses: {
        codex: {
          enabled: false,
          accentColor: 'not-a-colour',
          binaryPath: '/opt/codex',
          launchArgs: ['ok', '--token=1'],
          environment: [
            { name: 'GOOD', sensitive: false, value: 'v' },
            { name: 'bad name', sensitive: false, value: 'v' },
            { name: 'SECRET', sensitive: true, value: { encrypted: 'YWJj' } },
            { name: 'GOOD', sensitive: false, value: 'duplicate' },
          ],
          hiddenModels: ['a', 7, 'a', 'b'],
          customModels: [{ slug: 'mine' }],
          futureField: 1,
        },
        claude: 'garbage',
        'future-harness': { enabled: false, binaryPath: '/x' },
      },
    })
    expect(decoded.migrated).toBe(true)
    expect(decoded.settings).toEqual({
      automaticUpdateChecks: true,
      instances: {
        codex: {
          driver: 'codex',
          enabled: false,
          environment: [
            { name: 'GOOD', sensitive: false, value: 'v' },
            { name: 'SECRET', sensitive: true, value: { encrypted: 'YWJj' } },
          ],
          config: { binaryPath: '/opt/codex', hiddenModels: ['a', 'b'], customModels: [{ slug: 'mine' }] },
        },
      },
    })
    expect(decoded.unknownInstances).toEqual({
      claude: 'garbage',
      'future-harness': { driver: 'future-harness', enabled: false, config: { binaryPath: '/x' } },
    })
    expect(decodeHarnessSettingsFile('not an object').settings).toEqual({ automaticUpdateChecks: true, instances: {} })
  })

  it('decodes version 2 instances leniently and keeps unknown drivers raw', () => {
    const decoded = decodeHarnessSettingsFile({
      version: 2,
      automaticUpdateChecks: false,
      instances: {
        codex_work: { driver: 'codex', displayName: 'Work', config: { homePath: '~/.codex-work', apiKey: 'no' } },
        antigravity: { driver: 'antigravity', enabled: true, config: { authMethod: 'nope', gcpProject: 'p' } },
        claude: { driver: 'claude' },
        future: { driver: 'future-driver', config: { anything: true } },
        '1bad': { driver: 'codex' },
      },
    })
    expect(decoded.migrated).toBe(false)
    expect(decoded.settings.instances).toEqual({
      codex_work: { driver: 'codex', displayName: 'Work', config: { homePath: '~/.codex-work' } },
      antigravity: { driver: 'antigravity', enabled: true, config: { gcpProject: 'p' } },
    })
    expect(decoded.unknownInstances).toEqual({
      future: { driver: 'future-driver', config: { anything: true } },
      '1bad': { driver: 'codex' },
    })
  })

  it('lists synthesized default instances before extra instances', () => {
    const entries = listHarnessInstances({
      codex_work: { driver: 'codex', displayName: 'Work' },
      claude: { driver: 'claude', enabled: false },
    })
    const ids = entries.map(entry => entry.instanceId)
    expect(ids.at(-1)).toBe('codex_work')
    expect(ids).not.toContain('acp-registry')
    expect(ids).toContain('antigravity')
    expect(entries.find(entry => entry.instanceId === 'claude')).toMatchObject({
      isDefault: true,
      stored: true,
      enabled: false,
    })
    expect(entries.find(entry => entry.instanceId === 'antigravity')).toMatchObject({
      isDefault: true,
      stored: false,
      enabled: false,
    })
    expect(entries.find(entry => entry.instanceId === 'codex_work')).toMatchObject({ isDefault: false, enabled: true })
  })

  it('redacts sensitive values in the renderer view', () => {
    const stored: StoredHarnessSettings = {
      automaticUpdateChecks: false,
      instances: {
        antigravity: {
          driver: 'antigravity',
          config: { authMethod: 'gemini-api-key', apiKey: { encrypted: 'a2V5Y2lwaGVy' } },
        },
        codex: {
          driver: 'codex',
          environment: [
            { name: 'PLAIN', sensitive: false, value: 'visible' },
            { name: 'SECRET', sensitive: true, value: { encrypted: 'Y2lwaGVy' } },
          ],
        },
      },
    }
    const view = toHarnessSettingsView(stored, true)
    expect(Schema.decodeUnknownSync(harnessSettingsViewSchema)(view)).toEqual(view)
    expect(view.instances['antigravity']?.config).toEqual({ authMethod: 'gemini-api-key', apiKey: { redacted: true } })
    expect(JSON.stringify(view)).not.toContain('a2V5Y2lwaGVy')
    expect(view.instances['codex']?.environment).toEqual([
      { name: 'PLAIN', sensitive: false, value: 'visible' },
      { name: 'SECRET', sensitive: true, value: { redacted: true } },
    ])
    expect(JSON.stringify(view)).not.toContain('Y2lwaGVy')
    expect(() =>
      Schema.decodeUnknownSync(harnessSettingsViewSchema)({
        ...view,
        instances: {
          codex: { driver: 'codex', environment: [{ name: 'S', sensitive: true, value: { encrypted: 'YWJj' } }] },
        },
      }),
    ).toThrow()
  })
})

describe('maintenance and update contracts', () => {
  it('validates a maintenance row and caps update output', () => {
    const row = {
      instanceId: 'codex',
      driver: 'codex',
      advisory: {
        status: 'behind_latest',
        ownership: 'npm',
        currentVersion: '1.0.0',
        latestVersion: '1.1.0',
        updateCommand: 'npm install -g @openai/codex@latest',
        canUpdate: true,
      },
      updateState: {
        status: 'running',
        startedAt: '2026-11-24T10:00:00.000Z',
        finishedAt: null,
        message: null,
        outputTail: 'ok',
      },
      checkedAt: '2026-11-24T10:00:00.000Z',
    }
    expect(Schema.decodeUnknownSync(harnessMaintenanceRowSchema)(row)).toEqual(row)
    expect(() =>
      Schema.decodeUnknownSync(harnessMaintenanceRowSchema)({
        ...row,
        updateState: { ...row.updateState, outputTail: 'x'.repeat(10_001) },
      }),
    ).toThrow()
  })

  it('decodes an update status from an older producer with null release metadata', () => {
    const decoded = Schema.decodeUnknownSync(updateStatusSchema)({
      revision: 0,
      currentVersion: '1.0.0',
      latestVersion: null,
      updateAvailable: false,
      tag: null,
      phase: 'idle',
      installSupported: false,
      progress: null,
      message: null,
    })
    expect(decoded).toMatchObject({ releaseName: null, releaseNotes: null, releaseDate: null, checkedAt: null })
  })
})
