import * as Schema from 'effect/Schema'
import { describe, expect, it } from 'vitest'

import { harnessSpecs } from '../src/infrastructure/agent-harnesses/harnesses/index.js'
import { harnessMaintenanceRowSchema } from '../src/shared/schemas/harness-maintenance.js'
import {
  decodeHarnessSettingsFile,
  HARNESS_KINDS,
  harnessSettingsPatchSchema,
  harnessSettingsViewSchema,
  type StoredHarnessSettings,
  toHarnessSettingsView,
} from '../src/shared/schemas/harness-settings.js'
import { updateStatusSchema } from '../src/shared/schemas/updates.js'

const decodePatch = Schema.decodeUnknownSync(harnessSettingsPatchSchema)

describe('harness settings contract', () => {
  it('lists exactly the registered Harness kinds', () => {
    expect([...HARNESS_KINDS].sort()).toEqual(harnessSpecs.map(spec => spec.kind).sort())
  })

  it('accepts each patch and rejects unsafe runtime and environment input', () => {
    expect(decodePatch({ _tag: 'set-enabled', kind: 'codex', enabled: false })).toEqual({
      _tag: 'set-enabled',
      kind: 'codex',
      enabled: false,
    })
    expect(
      decodePatch({ _tag: 'set-runtime', kind: 'claude', binaryPath: '~/bin/claude', launchArgs: ['--verbose'] }),
    ).toMatchObject({ binaryPath: '~/bin/claude' })
    expect(decodePatch({ _tag: 'set-automatic-update-checks', enabled: false })).toBeTruthy()
    expect(decodePatch({ _tag: 'reset', kind: 'pi' })).toEqual({ _tag: 'reset', kind: 'pi' })
    expect(
      decodePatch({
        _tag: 'set-environment',
        kind: 'codex',
        environment: [
          { name: 'HTTPS_PROXY', sensitive: false, value: 'http://proxy' },
          { name: 'OPENAI_API_KEY', sensitive: true, value: 'sk-test' },
          { name: 'KEPT', sensitive: true, value: { redacted: true } },
        ],
      }),
    ).toBeTruthy()

    const rejected = [
      { _tag: 'set-runtime', kind: 'claude', binaryPath: null, launchArgs: ['--api-key=abc'] },
      { _tag: 'set-runtime', kind: 'claude', binaryPath: 'a\0b', launchArgs: null },
      { _tag: 'set-identity', kind: 'claude', displayName: 'Claude', accentColor: 'red' },
      { _tag: 'set-enabled', kind: 'unknown-harness', enabled: true },
      { _tag: 'set-environment', kind: 'codex', environment: [{ name: '1BAD', sensitive: false, value: 'x' }] },
      {
        _tag: 'set-environment',
        kind: 'codex',
        environment: [
          { name: 'A', sensitive: false, value: 'x' },
          { name: 'A', sensitive: false, value: 'y' },
        ],
      },
      // A plain variable may never carry the redaction marker.
      {
        _tag: 'set-environment',
        kind: 'codex',
        environment: [{ name: 'A', sensitive: false, value: { redacted: true } }],
      },
      { _tag: 'set-model-preferences', kind: 'codex', hidden: ['a', 'a'], favorites: [], order: [] },
    ]
    for (const patch of rejected) expect(() => decodePatch(patch), JSON.stringify(patch)).toThrow()
  })

  it('decodes the file leniently, dropping bad fields and entries and keeping unknown kinds raw', () => {
    const decoded = decodeHarnessSettingsFile({
      version: 1,
      automaticUpdateChecks: 'nope',
      extra: true,
      harnesses: {
        codex: {
          enabled: false,
          accentColor: 'not-a-colour',
          launchArgs: ['ok', '--token=1'],
          environment: [
            { name: 'GOOD', sensitive: false, value: 'v' },
            { name: 'bad name', sensitive: false, value: 'v' },
            { name: 'SECRET', sensitive: true, value: { encrypted: 'YWJj' } },
            { name: 'GOOD', sensitive: false, value: 'duplicate' },
          ],
          hiddenModels: ['a', 7, 'a', 'b'],
          futureField: 1,
        },
        claude: 'garbage',
        'future-harness': { enabled: false },
      },
    })
    expect(decoded.settings).toEqual({
      automaticUpdateChecks: true,
      harnesses: {
        codex: {
          enabled: false,
          environment: [
            { name: 'GOOD', sensitive: false, value: 'v' },
            { name: 'SECRET', sensitive: true, value: { encrypted: 'YWJj' } },
          ],
          hiddenModels: ['a', 'b'],
        },
      },
    })
    expect(decoded.unknownHarnesses).toEqual({ 'future-harness': { enabled: false } })
    expect(decodeHarnessSettingsFile('not an object').settings).toEqual({ automaticUpdateChecks: true, harnesses: {} })
  })

  it('redacts sensitive values in the renderer view', () => {
    const stored: StoredHarnessSettings = {
      automaticUpdateChecks: false,
      harnesses: {
        codex: {
          environment: [
            { name: 'PLAIN', sensitive: false, value: 'visible' },
            { name: 'SECRET', sensitive: true, value: { encrypted: 'Y2lwaGVy' } },
          ],
        },
      },
    }
    const view = toHarnessSettingsView(stored, true)
    expect(Schema.decodeUnknownSync(harnessSettingsViewSchema)(view)).toEqual(view)
    expect(view.harnesses.codex?.environment).toEqual([
      { name: 'PLAIN', sensitive: false, value: 'visible' },
      { name: 'SECRET', sensitive: true, value: { redacted: true } },
    ])
    expect(JSON.stringify(view)).not.toContain('Y2lwaGVy')
    expect(() =>
      Schema.decodeUnknownSync(harnessSettingsViewSchema)({
        ...view,
        harnesses: { codex: { environment: [{ name: 'S', sensitive: true, value: { encrypted: 'YWJj' } }] } },
      }),
    ).toThrow()
  })
})

describe('maintenance and update contracts', () => {
  it('validates a maintenance row and caps update output', () => {
    const row = {
      kind: 'codex',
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
