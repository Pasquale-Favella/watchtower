import * as Schema from 'effect/Schema'
import { describe, expect, it } from 'vitest'

import { harnessConfigFormFields, harnessSecretConfigKeys } from '../src/shared/schemas/harness-driver-config.js'
import {
  DEFAULT_INSTANCE_DRIVERS,
  deriveAvailableInstanceId,
  deriveInstanceId,
  FEATURED_HARNESS_DRIVERS,
  HARNESS_DRIVER_CATALOG,
  HARNESS_DRIVERS,
  harnessInstanceIdSchema,
  MORE_HARNESS_DRIVERS,
  resolveInstanceEnabled,
  validateInstanceId,
} from '../src/shared/schemas/harness-drivers.js'

describe('harness driver catalog', () => {
  it('describes every driver once and splits them into featured and more', () => {
    expect(Object.keys(HARNESS_DRIVER_CATALOG).sort()).toEqual([...HARNESS_DRIVERS].sort())
    const listed = [...FEATURED_HARNESS_DRIVERS, ...MORE_HARNESS_DRIVERS].map(info => info.driver)
    expect(listed.sort()).toEqual([...HARNESS_DRIVERS].sort())
    expect(FEATURED_HARNESS_DRIVERS.map(info => info.driver)).toEqual(
      expect.arrayContaining(['claude', 'codex', 'antigravity', 'acp-registry']),
    )
    expect(DEFAULT_INSTANCE_DRIVERS).not.toContain('acp-registry')
    expect(DEFAULT_INSTANCE_DRIVERS).toContain('antigravity')
  })

  it('derives, suffixes and validates instance ids', () => {
    expect(deriveInstanceId('codex', '  Work Account! ')).toBe('codex_work_account')
    expect(deriveInstanceId('codex', '!!!')).toBe('')
    expect(deriveAvailableInstanceId('codex', 'Work', new Set(['codex_work', 'codex_work_2']))).toBe('codex_work_3')
    const long = deriveAvailableInstanceId('acp-registry', 'x'.repeat(80), new Set([`acp-registry_${'x'.repeat(48)}`]))
    expect(long.length).toBeLessThanOrEqual(64)
    expect(Schema.is(harnessInstanceIdSchema)(long)).toBe(true)
    expect(validateInstanceId('codex_work')).toBeNull()
    expect(validateInstanceId('')).not.toBeNull()
    expect(validateInstanceId('1codex')).not.toBeNull()
    expect(validateInstanceId('a'.repeat(65))).not.toBeNull()
  })

  it('resolves enablement from the instance, then the driver default', () => {
    expect(resolveInstanceEnabled({ driver: 'antigravity' })).toBe(false)
    expect(resolveInstanceEnabled({ driver: 'antigravity', enabled: true })).toBe(true)
    expect(resolveInstanceEnabled({ driver: 'claude' })).toBe(true)
    expect(resolveInstanceEnabled({ driver: 'claude', enabled: false })).toBe(false)
  })

  it('annotates each driver config for the form, with the API key as the only secret', () => {
    expect(
      harnessConfigFormFields('antigravity')
        .filter(field => !field.hidden)
        .map(field => field.key),
    ).toEqual(['authMethod', 'apiKey', 'gcpProject', 'gcpLocation', 'binaryPath'])
    expect(harnessConfigFormFields('claude').map(field => field.key)).toEqual(
      expect.arrayContaining(['binaryPath', 'homePath', 'launchArgs', 'customModels']),
    )
    expect(harnessConfigFormFields('gemini').map(field => field.key)).not.toContain('homePath')
    expect(harnessConfigFormFields('acp-registry').find(field => field.key === 'commandArgs')).toMatchObject({
      control: 'args',
      hidden: true,
    })
    for (const driver of HARNESS_DRIVERS)
      expect(harnessSecretConfigKeys(driver)).toEqual(driver === 'antigravity' ? ['apiKey'] : [])
  })
})
