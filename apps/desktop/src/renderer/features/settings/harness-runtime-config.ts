import {
  type HarnessConfigFormField,
  type HarnessConfigKey,
  type HarnessInstanceConfigInput,
  harnessInstanceConfigInputSchema,
  type HarnessInstanceConfigView,
  harnessSecretConfigKeys,
} from '@watchtower/shared/schemas/harness-driver-config'
import type { HarnessDriver } from '@watchtower/shared/schemas/harness-drivers'
import {
  HARNESS_REDACTED_VALUE,
  HARNESS_SETTINGS_LIMITS,
  harnessBinaryPathSchema,
  type HarnessInstanceConfig,
  type HarnessInstanceView,
  harnessLaunchArgsSchema,
} from '@watchtower/shared/schemas/harness-settings'
import * as Schema from 'effect/Schema'

export const HARNESS_ACCENT_PRESETS = [
  '#ef4444',
  '#f97316',
  '#eab308',
  '#22c55e',
  '#14b8a6',
  '#3b82f6',
  '#8b5cf6',
  '#ec4899',
] as const

export function hasCustomSettings(settings: HarnessInstanceView | undefined): boolean {
  if (!settings) return false
  const { config, ...rest } = settings
  return [...Object.entries(rest), ...Object.entries(config ?? {})].some(
    ([key, value]) => key !== 'driver' && value !== undefined && !(Array.isArray(value) && value.length === 0),
  )
}

const isBinaryPath = Schema.is(harnessBinaryPathSchema)
const isLaunchArgs = Schema.is(harnessLaunchArgsSchema)

/** Null when valid. An empty path means "look it up on PATH". */
export function binaryPathIssue(value: string): string | null {
  const trimmed = value.trim()
  if (trimmed === '') return null
  return isBinaryPath(trimmed)
    ? null
    : `Path must be at most ${HARNESS_SETTINGS_LIMITS.binaryPath} characters with no NUL.`
}

/** One per list entry; blank entries are dropped. */
export function normalizeLaunchArgs(args: readonly string[]): string[] {
  return args.filter(arg => arg.trim() !== '')
}

export function launchArgsIssue(args: readonly string[]): string | null {
  return isLaunchArgs(normalizeLaunchArgs(args))
    ? null
    : 'Launch arguments cannot contain NUL characters, credential options or credential values.'
}

export function isAccentColor(value: string): boolean {
  return /^#[0-9a-fA-F]{6}$/.test(value)
}

/** A list becomes one entry per line; a secret never shows. */
export function configFieldText(
  config: HarnessInstanceConfigView | undefined,
  field: Pick<HarnessConfigFormField, 'key' | 'secret'>,
): string {
  if (field.secret) return ''
  const value: unknown = config?.[field.key]
  if (Array.isArray(value)) return value.join('\n')
  return typeof value === 'string' ? value : ''
}

export function configFieldSwitch(
  config: HarnessInstanceConfigView | undefined,
  field: Pick<HarnessConfigFormField, 'key'>,
): boolean {
  const value: unknown = config?.[field.key]
  return value === true
}

export function configSecretStored(
  config: HarnessInstanceConfigView | undefined,
  field: Pick<HarnessConfigFormField, 'key'>,
): boolean {
  const value: unknown = config?.[field.key]
  return typeof value === 'object' && value !== null && 'redacted' in value
}

export type ConfigCommit =
  { readonly ok: true; readonly config: HarnessInstanceConfigInput } | { readonly ok: false; readonly message: string }

const isConfigInput = Schema.is(harnessInstanceConfigInputSchema)

function fieldIssue(field: HarnessConfigFormField): string {
  if (field.control === 'args')
    return `${field.label} cannot contain NUL characters, credential options or credential values.`
  return `${field.label} is not valid. Check its length and remove NUL characters.`
}

/**
 * An emptied field is removed unless its annotation says `persist`. A secret is sent as typed (main encrypts it) and an
 * emptied one is cleared. Checked against the same input schema main applies.
 */
export function commitConfigField(
  config: HarnessInstanceConfigView | undefined,
  field: HarnessConfigFormField,
  input: string | boolean,
): ConfigCommit {
  const { key } = field
  const without: Record<string, unknown> = Object.fromEntries(
    Object.entries(config ?? {}).filter(([name]) => name !== key),
  )
  const issue = (message: string): ConfigCommit => ({ ok: false, message })
  let value: unknown
  if (field.control === 'switch') {
    value = input === true || field.clearWhenEmpty === 'persist' ? input === true : undefined
  } else if (field.control === 'args') {
    const args = normalizeLaunchArgs(String(input).split('\n'))
    value = args.length > 0 || field.clearWhenEmpty === 'persist' ? args : undefined
  } else {
    const text = field.secret ? String(input) : String(input).trim()
    if (text === '' && field.clearWhenEmpty === 'persist') return issue(`${field.label} cannot be empty.`)
    value = text === '' ? undefined : text
  }
  const next = value === undefined ? without : { ...without, [key]: value }
  return isConfigInput(next) ? { ok: true, config: next } : issue(fieldIssue(field))
}

export function withInstanceConfig(
  instance: HarnessInstanceView,
  config: HarnessInstanceConfigInput,
): HarnessInstanceConfig {
  const rest = Object.fromEntries(Object.entries(instance).filter(([name]) => name !== 'config'))
  const base = { ...rest, driver: instance.driver }
  return Object.keys(config).length > 0 ? { ...base, config } : base
}

/** The plaintext of a secret lives only in the request, never in page state. */
export function redactSentSecrets(
  driver: HarnessDriver,
  config: HarnessInstanceConfigInput,
): HarnessInstanceConfigView {
  const secrets = new Set<HarnessConfigKey>(harnessSecretConfigKeys(driver))
  return Object.fromEntries(
    Object.entries(config).map(([key, value]) =>
      secrets.has(key as HarnessConfigKey) && typeof value === 'string' ? [key, HARNESS_REDACTED_VALUE] : [key, value],
    ),
  ) as HarnessInstanceConfigView
}
