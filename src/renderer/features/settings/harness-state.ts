import * as Schema from 'effect/Schema'

import { acpRegistryIconUrlForAgent } from '@/renderer/features/coach-skills/acp-registry-icon-url'
import type { CoachHarnessRow } from '@/shared/schemas/agents.js'
import {
  type HarnessConfigFormField,
  type HarnessConfigKey,
  type HarnessInstanceConfigInput,
  harnessInstanceConfigInputSchema,
  type HarnessInstanceConfigView,
  harnessSecretConfigKeys,
} from '@/shared/schemas/harness-driver-config.js'
import {
  type HarnessDriver,
  harnessDriverInfo,
  type HarnessInstanceId,
  isHarnessKind,
} from '@/shared/schemas/harness-drivers.js'
import type {
  HarnessMaintenanceRow,
  HarnessUpdateState,
  HarnessVersionAdvisory,
} from '@/shared/schemas/harness-maintenance.js'
import {
  HARNESS_KINDS,
  HARNESS_REDACTED_VALUE,
  HARNESS_SETTINGS_LIMITS,
  harnessBinaryPathSchema,
  type HarnessCustomModel,
  harnessEnvironmentNameSchema,
  type HarnessEnvironmentVariableInput,
  type HarnessEnvironmentVariableView,
  type HarnessInstanceConfig,
  type HarnessInstanceView,
  type HarnessKind,
  harnessLaunchArgsSchema,
  type HarnessSettingsView,
  listHarnessInstances,
} from '@/shared/schemas/harness-settings.js'

/** Display name of each Harness kind before the user renames it (the driver catalog label). */
export const HARNESS_DEFAULT_NAMES: Record<HarnessKind, string> = Object.fromEntries(
  HARNESS_KINDS.map(kind => [kind, harnessDriverInfo(kind).label]),
) as Record<HarnessKind, string>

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

// ── Status ───────────────────────────────────────────────────────────────────

export type HarnessTone = 'ready' | 'warning' | 'error' | 'disabled' | 'pending' | 'not-installed'

export const HARNESS_TONE_LABELS: Record<HarnessTone, string> = {
  ready: 'Ready',
  warning: 'Needs attention',
  error: 'Unavailable',
  disabled: 'Disabled',
  pending: 'Checking…',
  'not-installed': 'Not installed',
}

export interface HarnessAuthSummary {
  readonly label: string
  readonly signedIn: boolean | null
  readonly loginCommand: string | null
}

/** One Harness Instance as the Providers page shows it: settings, lifecycle row and maintenance row merged. */
export interface HarnessInstanceItem {
  readonly instanceId: HarnessInstanceId
  readonly driver: HarnessDriver
  /** The driver's default instance (its id equals the driver kind). Reset applies to it, delete to the others. */
  readonly isDefault: boolean
  /** The driver's name before the user renames the instance. */
  readonly defaultName: string
  readonly displayName: string
  readonly accentColor: string | null
  readonly badgeLabel: string | null
  readonly enabled: boolean
  /**
   * This harness was found on the machine: the lifecycle probe has a row for it, and a disabled one, which is never
   * probed, names the executable it would run.
   */
  readonly detected: boolean
  readonly tone: HarnessTone
  readonly headline: string
  readonly detail: string | null
  readonly auth: HarnessAuthSummary | null
  readonly version: string | null
  /** Binary the lifecycle probe is using right now. */
  readonly binaryPath: string | null
  readonly advisory: HarnessVersionAdvisory | null
  readonly updateAvailable: boolean
  /** A one-click update is possible and sensible (detected, enabled, behind, Watchtower can run it). */
  readonly canUpdate: boolean
  readonly updateState: HarnessUpdateState | null
  readonly checkedAt: string | null
  /** The stored instance; undefined for a default instance nobody has edited. */
  readonly settings: HarnessInstanceView | undefined
}

/** A default instance of a spec-backed Harness kind: what the sidebar update flow and "Update all" address. */
export type HarnessEntry = HarnessInstanceItem & { readonly driver: HarnessKind; readonly kind: HarnessKind }

export interface HarnessEntryInputs {
  readonly settings: HarnessSettingsView | null
  /** Lifecycle rows; null until the first snapshot. */
  readonly rows: readonly CoachHarnessRow[] | null
  readonly maintenance: readonly HarnessMaintenanceRow[] | null
}

function toneFor(enabled: boolean, row: CoachHarnessRow | undefined, rowsLoaded: boolean): HarnessTone {
  if (!enabled || row?.status === 'disabled') return 'disabled'
  if (row === undefined) return rowsLoaded ? 'not-installed' : 'pending'
  return row.status
}

function authSummary(row: CoachHarnessRow | undefined): HarnessAuthSummary | null {
  if (!row) return null
  const { status, label, loginCommand } = row.auth
  const command = loginCommand ?? null
  if (status === 'configured') return { label: label ?? 'Signed in', signedIn: true, loginCommand: command }
  if (status === 'unauthenticated') return { label: 'Not signed in', signedIn: false, loginCommand: command }
  return { label: 'Sign-in not reported', signedIn: null, loginCommand: command }
}

function headlineFor(tone: HarnessTone, row: CoachHarnessRow | undefined): { headline: string; detail: string | null } {
  const message = row?.message?.trim() || null
  switch (tone) {
    case 'ready':
      return { headline: HARNESS_TONE_LABELS.ready, detail: message }
    case 'warning':
    case 'error':
      return { headline: message ?? HARNESS_TONE_LABELS[tone], detail: message ? HARNESS_TONE_LABELS[tone] : null }
    case 'pending':
    case 'disabled':
    case 'not-installed':
      return { headline: HARNESS_TONE_LABELS[tone], detail: null }
    default: {
      const unreachable: never = tone
      return unreachable
    }
  }
}

/**
 * Merges settings, lifecycle rows and maintenance rows into one item per Harness Instance: every driver's default
 * instance first (driver order), then the instances the user added (stored order).
 */
export function mergeHarnessInstances(inputs: HarnessEntryInputs): HarnessInstanceItem[] {
  const rowsLoaded = inputs.rows !== null
  return listHarnessInstances(inputs.settings?.instances ?? {}).map(
    ({ instanceId, driver, isDefault, stored, enabled, instance }) => {
      const info = harnessDriverInfo(driver)
      const settings = stored ? instance : undefined
      const row = inputs.rows?.find(candidate => candidate.instanceId === instanceId)
      const maintenance = inputs.maintenance?.find(candidate => candidate.instanceId === instanceId) ?? null
      const advisory = maintenance?.advisory ?? null
      const tone = toneFor(enabled, row, rowsLoaded)
      const { headline, detail } = headlineFor(tone, row)
      const updateAvailable = advisory?.status === 'behind_latest'
      const installed = tone !== 'not-installed' && tone !== 'pending'
      return {
        instanceId,
        driver,
        isDefault,
        defaultName: info.label,
        displayName: settings?.displayName ?? info.label,
        accentColor: settings?.accentColor ?? null,
        badgeLabel: info.badgeLabel ?? null,
        enabled,
        detected: row !== undefined && (row.status !== 'disabled' || row.binaryPath !== undefined),
        tone,
        headline,
        detail,
        auth: tone === 'disabled' || tone === 'not-installed' ? null : authSummary(row),
        version: row?.version ?? advisory?.currentVersion ?? null,
        // A disabled instance runs nothing, so its executable is not "in use".
        binaryPath: tone === 'disabled' ? null : (row?.binaryPath ?? null),
        advisory,
        updateAvailable,
        canUpdate: updateAvailable && advisory?.canUpdate === true && enabled && installed,
        updateState: maintenance?.updateState ?? null,
        checkedAt: maintenance?.checkedAt ?? null,
        settings,
      }
    },
  )
}

/** The default instance of each spec-backed Harness kind, which the sidebar and "Update all" address by kind. */
export function mergeHarnessEntries(inputs: HarnessEntryInputs): HarnessEntry[] {
  return mergeHarnessInstances(inputs).flatMap(item =>
    item.isDefault && isHarnessKind(item.driver) ? [{ ...item, driver: item.driver, kind: item.driver }] : [],
  )
}

/** Detected instances keep their order and the ones that were not found sink to the end of the list. */
export function sortHarnessInstances<T extends Pick<HarnessInstanceItem, 'tone'>>(items: readonly T[]): T[] {
  return [
    ...items.filter(item => item.tone !== 'not-installed'),
    ...items.filter(item => item.tone === 'not-installed'),
  ]
}

/** What the Providers list needs besides each item to decide which rows are worth showing. */
export interface ProviderVisibility {
  /** The instance a deep link asked for (sidebar pill, update flow): shown even when it is not set up. */
  readonly focusId: string | null
  /** Drivers whose Managed Runtime is installed on disk (Antigravity today). */
  readonly managedRuntimeDrivers: ReadonlySet<HarnessDriver>
}

type ProviderVisibilityFields = Pick<
  HarnessInstanceItem,
  'instanceId' | 'driver' | 'isDefault' | 'enabled' | 'detected' | 'settings'
>

/**
 * A stored default instance that holds nothing but `enabled: false`: what switching a default off leaves behind. It
 * carries no configuration worth listing on its own.
 */
export function isToggledOffDefault(item: Pick<HarnessInstanceItem, 'isDefault' | 'settings'>): boolean {
  const stored = item.settings
  if (!item.isDefault || stored === undefined || stored.enabled !== false) return false
  return (
    stored.displayName === undefined &&
    stored.accentColor === undefined &&
    (stored.environment?.length ?? 0) === 0 &&
    Object.values(stored.config ?? {}).every(value => value === undefined)
  )
}

/**
 * Whether a row earns its place in the Providers list. A stored instance does (the user configured it, extras
 * included), except a default that was only switched off and is not on this machine. An unconfigured default does only
 * when the harness was found on this machine and is enabled. Antigravity starts disabled, so it needs its managed
 * runtime or a stored setting. The deep-link target is always listed. Every other driver is offered by Add provider,
 * which sets up a hidden default in place.
 */
export function isProviderShown(item: ProviderVisibilityFields, visibility: ProviderVisibility): boolean {
  if (item.instanceId === visibility.focusId || visibility.managedRuntimeDrivers.has(item.driver)) return true
  if (item.settings !== undefined) return item.detected || !isToggledOffDefault(item)
  return item.detected && item.enabled
}

/** The items the Providers list shows, in their given order. */
export function visibleHarnessInstances<T extends ProviderVisibilityFields>(
  items: readonly T[],
  visibility: ProviderVisibility,
): T[] {
  return items.filter(item => isProviderShown(item, visibility))
}

/** Keeps the selection while it exists; otherwise the first detected instance, then the first one. */
export function resolveSelectedInstanceId(
  selected: string | null,
  items: readonly Pick<HarnessInstanceItem, 'instanceId' | 'tone'>[],
): HarnessInstanceId | null {
  if (selected !== null && items.some(item => item.instanceId === selected)) return selected
  return (items.find(item => item.tone !== 'not-installed') ?? items[0])?.instanceId ?? null
}

/** Only default instances of command-line drivers have version rows today (other ids answer "not detected"). */
export function supportsMaintenance(item: Pick<HarnessInstanceItem, 'isDefault' | 'driver'>): boolean {
  return item.isDefault && isHarnessKind(item.driver)
}

export interface AdvisoryPresentation {
  readonly title: string
  readonly detail: string
  readonly updateCommand: string | null
  readonly canUpdate: boolean
}

/** What the update-available popover says, or null when the instance is not behind its latest version. */
export function advisoryPresentation(
  item: Pick<HarnessInstanceItem, 'advisory' | 'updateAvailable' | 'enabled' | 'displayName'>,
): AdvisoryPresentation | null {
  const advisory = item.advisory
  if (!item.updateAvailable || advisory === null) return null
  const versions =
    advisory.currentVersion && advisory.latestVersion
      ? `${item.displayName} ${advisory.currentVersion} can be updated to ${advisory.latestVersion}.`
      : advisory.latestVersion
        ? `${item.displayName} ${advisory.latestVersion} is available.`
        : `A newer version of ${item.displayName} is available.`
  return {
    title: 'Update available',
    detail: advisory.canUpdate
      ? versions
      : `${versions} ${advisory.manualReason ?? 'This installation has to be updated manually.'}`,
    updateCommand: advisory.updateCommand,
    canUpdate: advisory.canUpdate && item.enabled,
  }
}

/** A version as it reads beside a name: `1.2.3` becomes `v1.2.3`; other strings are shown as they are. */
export function formatVersionLabel(version: string | null | undefined): string | null {
  if (!version) return null
  return /^\d/.test(version) ? `v${version}` : version
}

const EMAIL_PATTERN = /[^\s@]+@[^\s@]+\.[^\s@]+/

/** The registry agent's own icon for an `acp-registry` instance that runs a registry agent; null otherwise. */
export function instanceIconUrl(item: Pick<HarnessInstanceItem, 'driver' | 'settings'>): string | null {
  const config = item.settings?.config
  if (item.driver !== 'acp-registry' || config?.source === 'local') return null
  return acpRegistryIconUrlForAgent(config?.agentId)
}

/** Hides most of an email address: `jane@example.com` becomes `j•••@e•••.com`. */
export function maskEmail(email: string): string {
  const at = email.indexOf('@')
  const local = email.slice(0, at)
  const domain = email.slice(at + 1)
  const dot = domain.lastIndexOf('.')
  return `${local.slice(0, 1)}•••@${domain.slice(0, 1)}•••${dot >= 0 ? domain.slice(dot) : ''}`
}

/** Splits an authentication label around the email address it names, when it names one. */
export function splitAuthEmail(label: string): { prefix: string; email: string; suffix: string } | null {
  const match = EMAIL_PATTERN.exec(label)
  if (!match) return null
  return { prefix: label.slice(0, match.index), email: match[0], suffix: label.slice(match.index + match[0].length) }
}

export function isUpdateInFlight(state: HarnessUpdateState | null): boolean {
  return state?.status === 'queued' || state?.status === 'running'
}

/** Harnesses "Update all" would update: one-click candidates that are not already updating. */
export function updateCandidates<T extends Pick<HarnessInstanceItem, 'canUpdate' | 'updateState'>>(
  entries: readonly T[],
): T[] {
  return entries.filter(entry => entry.canUpdate && !isUpdateInFlight(entry.updateState))
}

export function updateAllTooltip(candidates: readonly Pick<HarnessInstanceItem, 'displayName' | 'advisory'>[]): string {
  if (candidates.length === 0) return 'Every Harness Watchtower can update is already up to date.'
  const lines = candidates.map(entry => {
    const advisory = entry.advisory
    const versions =
      advisory?.currentVersion && advisory.latestVersion
        ? ` (${advisory.currentVersion} to ${advisory.latestVersion})`
        : ''
    return `${entry.displayName}${versions}`
  })
  return `Updates ${candidates.length === 1 ? '1 Harness' : `${candidates.length} Harnesses`}:\n${lines.join('\n')}`
}

export function describeUpdateState(state: HarnessUpdateState | null, name: string): string | null {
  if (!state) return null
  switch (state.status) {
    case 'queued':
      return `Waiting to update ${name}…`
    case 'running':
      return `Updating ${name}…`
    case 'succeeded':
      return state.message ?? `${name} was updated.`
    case 'unchanged':
      return state.message ?? `${name} is already up to date.`
    case 'failed':
      return state.message ?? `${name} could not be updated.`
  }
}

/** The newest version-check time across the rows, or null when nothing was checked yet. */
export function latestCheckedAt(rows: readonly HarnessMaintenanceRow[] | null): string | null {
  let newest: string | null = null
  for (const row of rows ?? []) {
    if (row.checkedAt !== null && (newest === null || Date.parse(row.checkedAt) > Date.parse(newest))) {
      newest = row.checkedAt
    }
  }
  return newest
}

export function formatLastChecked(checkedAt: string | null, now: number): string {
  if (checkedAt === null) return 'Never checked'
  const time = Date.parse(checkedAt)
  if (Number.isNaN(time)) return 'Never checked'
  const minutes = Math.floor(Math.max(0, now - time) / 60_000)
  if (minutes < 1) return 'Checked just now'
  if (minutes < 60) return `Checked ${minutes} ${minutes === 1 ? 'minute' : 'minutes'} ago`
  const hours = Math.floor(minutes / 60)
  if (hours < 24) return `Checked ${hours} ${hours === 1 ? 'hour' : 'hours'} ago`
  const days = Math.floor(hours / 24)
  return `Checked ${days} ${days === 1 ? 'day' : 'days'} ago`
}

/** True when the Harness has any non-default setting, so "Reset to defaults" has something to do. */
export function hasCustomSettings(settings: HarnessInstanceView | undefined): boolean {
  if (!settings) return false
  const { config, ...rest } = settings
  return [...Object.entries(rest), ...Object.entries(config ?? {})].some(
    ([key, value]) => key !== 'driver' && value !== undefined && !(Array.isArray(value) && value.length === 0),
  )
}

// ── Runtime ──────────────────────────────────────────────────────────────────

const isBinaryPath = Schema.is(harnessBinaryPathSchema)
const isLaunchArgs = Schema.is(harnessLaunchArgsSchema)

/** Null when valid. An empty path means "look it up on PATH" and is valid. */
export function binaryPathIssue(value: string): string | null {
  const trimmed = value.trim()
  if (trimmed === '') return null
  return isBinaryPath(trimmed)
    ? null
    : `Path must be at most ${HARNESS_SETTINGS_LIMITS.binaryPath} characters with no NUL.`
}

/** Launch arguments, one per list entry; blank entries are dropped. */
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

// ── Generated runtime form ───────────────────────────────────────────────────

/** The text a form field shows for `config`: a list becomes one entry per line, a secret never shows. */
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

/** True when a secret field has a value held (encrypted) in main. */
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
 * The config after editing one generated form field, or the message to show. Text is trimmed; an emptied field is
 * removed unless the annotation says `persist`; a secret is sent as typed (main encrypts it) and an emptied one is
 * cleared. The whole config is checked against the same input schema main applies, so nothing invalid is sent.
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

/** The instance with `config` as its whole configuration (an empty one is left out), ready to write back. */
export function withInstanceConfig(
  instance: HarnessInstanceView,
  config: HarnessInstanceConfigInput,
): HarnessInstanceConfig {
  const rest = Object.fromEntries(Object.entries(instance).filter(([name]) => name !== 'config'))
  const base = { ...rest, driver: instance.driver }
  return Object.keys(config).length > 0 ? { ...base, config } : base
}

/**
 * The config as the page keeps it after a save was sent: every secret just typed is shown as stored. The plaintext
 * lives only in the request, never in page state.
 */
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

// ── Environment variables ────────────────────────────────────────────────────

export interface EnvironmentDraft {
  readonly id: string
  readonly name: string
  readonly sensitive: boolean
  /** Plaintext being edited. Empty for a stored sensitive value that was not touched. */
  readonly value: string
  /** The value is held encrypted in main and shown redacted until replaced. */
  readonly stored: boolean
  /** Name under which the stored value exists; a rename needs the value re-entered. */
  readonly savedName: string | null
}

export const isEnvironmentName = Schema.is(harnessEnvironmentNameSchema)

export function environmentToDrafts(
  environment: readonly HarnessEnvironmentVariableView[] | undefined,
): EnvironmentDraft[] {
  return (environment ?? []).map(variable =>
    variable.sensitive
      ? {
          id: `env:${variable.name}`,
          name: variable.name,
          sensitive: true,
          value: '',
          stored: true,
          savedName: variable.name,
        }
      : {
          id: `env:${variable.name}`,
          name: variable.name,
          sensitive: false,
          value: variable.value,
          stored: false,
          savedName: null,
        },
  )
}

export function emptyEnvironmentDraft(id: string): EnvironmentDraft {
  return { id, name: '', sensitive: false, value: '', stored: false, savedName: null }
}

export function renameEnvironmentDraft(draft: EnvironmentDraft, name: string): EnvironmentDraft {
  const renamedStored = draft.stored && name !== draft.savedName
  return renamedStored ? { ...draft, name, stored: false, value: '' } : { ...draft, name }
}

export function editEnvironmentDraftValue(draft: EnvironmentDraft, value: string): EnvironmentDraft {
  return { ...draft, value, stored: false }
}

/**
 * A stored value cannot be revealed, so turning "sensitive" off asks for the value again (the row is incomplete until
 * it is typed, see `environmentDraftsToInput`). Turning it back on before anything was typed keeps the stored secret.
 */
export function setDraftSensitive(draft: EnvironmentDraft, sensitive: boolean): EnvironmentDraft {
  if (draft.sensitive === sensitive) return draft
  if (draft.stored) return { ...draft, sensitive, stored: false, value: '' }
  if (sensitive && draft.savedName !== null && draft.name === draft.savedName && draft.value === '') {
    return { ...draft, sensitive, stored: true }
  }
  return { ...draft, sensitive }
}

/** An untouched empty row (no name, no value) is not an error, just not saved. */
function isBlankDraft(draft: EnvironmentDraft): boolean {
  return draft.name.trim() === '' && draft.value === '' && !draft.stored
}

export type EnvironmentCommit =
  | { readonly ok: true; readonly environment: HarnessEnvironmentVariableInput[] }
  | { readonly ok: false; readonly message: string }

export function environmentDraftsToInput(drafts: readonly EnvironmentDraft[]): EnvironmentCommit {
  const environment: HarnessEnvironmentVariableInput[] = []
  const seen = new Set<string>()
  for (const draft of drafts) {
    if (isBlankDraft(draft)) continue
    const name = draft.name.trim()
    if (name === '') return { ok: false, message: 'Every variable needs a name.' }
    if (!isEnvironmentName(name))
      return {
        ok: false,
        message: `"${name}" is not a valid name. Use letters, digits and underscores, not starting with a digit.`,
      }
    if (seen.has(name)) return { ok: false, message: `"${name}" is listed more than once.` }
    seen.add(name)
    if (draft.value.length > HARNESS_SETTINGS_LIMITS.environmentValue)
      return { ok: false, message: `The value of ${name} is too long.` }
    if (draft.value.includes('\0')) return { ok: false, message: `The value of ${name} contains a NUL character.` }
    if (draft.sensitive) {
      if (draft.stored && draft.savedName === name) {
        environment.push({ name, sensitive: true, value: HARNESS_REDACTED_VALUE })
        continue
      }
      if (draft.value === '') return { ok: false, message: `Enter a value for ${name}.` }
      environment.push({ name, sensitive: true, value: draft.value })
    } else {
      // A secret that was un-marked keeps `savedName` but has no value to send. An empty plain variable would
      // overwrite the stored secret, so the value has to be entered first.
      if (draft.savedName !== null && draft.value === '') return { ok: false, message: `Enter a value for ${name}.` }
      environment.push({ name, sensitive: false, value: draft.value })
    }
  }
  if (environment.length > HARNESS_SETTINGS_LIMITS.environmentVariables)
    return { ok: false, message: `At most ${HARNESS_SETTINGS_LIMITS.environmentVariables} variables are allowed.` }
  return { ok: true, environment }
}

/** True when sending `environment` would change nothing (sensitive values compared by their redaction marker only). */
export function isEnvironmentUnchanged(
  environment: readonly HarnessEnvironmentVariableInput[],
  saved: readonly HarnessEnvironmentVariableView[] | undefined,
): boolean {
  const current = saved ?? []
  if (environment.length !== current.length) return false
  return environment.every((variable, index) => {
    const other = current[index]
    if (!other || other.name !== variable.name || other.sensitive !== variable.sensitive) return false
    if (variable.sensitive) return typeof variable.value === 'object'
    return other.sensitive === false && other.value === variable.value
  })
}

function isUnchangedSince(draft: EnvironmentDraft, sent: readonly EnvironmentDraft[]): boolean {
  const earlier = sent.find(candidate => candidate.id === draft.id)
  return earlier !== undefined && isCleanDraft(draft, { ...earlier, name: earlier.name.trim() })
}

function isRemovedUntouched(
  draft: EnvironmentDraft,
  previous: EnvironmentDraft | undefined,
  sent: readonly EnvironmentDraft[],
): boolean {
  return (previous !== undefined && isCleanDraft(draft, previous)) || isUnchangedSince(draft, sent)
}

function isUnchangedFromPrevious(draft: EnvironmentDraft, previous: EnvironmentDraft | undefined): boolean {
  return previous !== undefined && isCleanDraft(draft, previous)
}

function isCleanDraft(draft: EnvironmentDraft, saved: EnvironmentDraft): boolean {
  return (
    draft.name.trim() === saved.name &&
    draft.sensitive === saved.sensitive &&
    draft.value === saved.value &&
    draft.stored === saved.stored
  )
}

/**
 * Follows the stored view when it changes (another window, a refetch, the result of a save) without losing edits:
 * rows that match the stored variable are refreshed from it and keep their ids; a row with unsaved changes (a typed
 * value, a renamed or un-marked variable, a new row) stays as the user left it, in the place of the variable it edits.
 * Stored secrets that no longer exist are dropped. Variables that appeared elsewhere are listed.
 *
 * `sent` is what the last save carried. A row still identical to it has no edits since, even though it cannot equal
 * the stored view (a typed secret is stored redacted), so it follows the stored view too.
 */
export function reconcileEnvironmentDrafts(
  current: readonly EnvironmentDraft[],
  saved: readonly HarnessEnvironmentVariableView[] | undefined,
  sent: readonly EnvironmentDraft[] = [],
  previous: readonly HarnessEnvironmentVariableView[] | undefined = undefined,
): EnvironmentDraft[] {
  const savedDrafts = environmentToDrafts(saved)
  const previousByName = new Map(environmentToDrafts(previous).map(draft => [draft.name, draft]))
  const savedByName = new Map(savedDrafts.map(draft => [draft.name, draft]))
  /** The current row that stands for each stored variable. */
  const standingFor = new Map<string, EnvironmentDraft>()
  const unsaved: EnvironmentDraft[] = []
  for (const draft of current) {
    const name = draft.name.trim()
    const match = savedByName.get(name)
    if (match !== undefined && !standingFor.has(name)) {
      const clean = isCleanDraft(draft, match) || isUnchangedSince(draft, sent)
      standingFor.set(name, clean ? { ...match, id: draft.id } : draft)
      continue
    }
    // A renamed row that has not been saved yet still edits the variable it started from.
    const origin = draft.savedName ?? (draft.id.startsWith('env:') ? draft.id.slice(4) : null)
    if (origin !== null && savedByName.has(origin) && !standingFor.has(origin)) {
      standingFor.set(origin, draft)
    } else if (
      origin !== null &&
      !savedByName.has(origin) &&
      isRemovedUntouched(draft, previousByName.get(origin), sent)
    ) {
      // The stored variable went away (Reset, another window) and this row still shows it unedited: drop it.
      continue
    } else if (origin === null && isUnchangedFromPrevious(draft, previousByName.get(name))) {
      // A row typed in this session (its id is not derived from a stored name) that was saved and not edited since.
      continue
    } else if (!draft.stored) {
      unsaved.push(draft)
    }
  }
  return [...savedDrafts.map(draft => standingFor.get(draft.name) ?? draft), ...unsaved]
}

// ── Models ───────────────────────────────────────────────────────────────────

export interface DiscoveredModel {
  readonly id: string
  readonly label: string
  readonly description?: string | undefined
}

export interface HarnessModelPreferences {
  readonly hidden: readonly string[]
  readonly favorites: readonly string[]
  readonly order: readonly string[]
  readonly customModels: readonly HarnessCustomModel[]
}

export type HarnessModelGroup = 'favorite' | 'visible' | 'hidden'

export interface HarnessModelRow {
  readonly slug: string
  readonly name: string
  readonly description: string | null
  readonly isCustom: boolean
  /** A favourite the Harness no longer reports; listed so its star can be cleared. */
  readonly unreported: boolean
  readonly hidden: boolean
  readonly favorite: boolean
  readonly group: HarnessModelGroup
  readonly canMoveUp: boolean
  readonly canMoveDown: boolean
}

export interface HarnessModelList {
  readonly rows: readonly HarnessModelRow[]
  /** Every slug in preferred order before grouping; the base for move up/down. */
  readonly baseOrder: readonly string[]
}

export function preferencesFromSettings(settings: HarnessInstanceView | undefined): HarnessModelPreferences {
  return {
    hidden: settings?.config?.hiddenModels ?? [],
    favorites: settings?.config?.favoriteModels ?? [],
    order: settings?.config?.modelOrder ?? [],
    customModels: settings?.config?.customModels ?? [],
  }
}

/** Slugs listed in `order` come first in that order; the rest follow in their original order. */
export function applyModelOrder<T extends { readonly slug: string }>(
  items: readonly T[],
  order: readonly string[],
): T[] {
  const rank = new Map(order.map((slug, index) => [slug, index]))
  return items
    .map((item, index) => ({ item, index }))
    .sort((a, b) => {
      const left = rank.get(a.item.slug)
      const right = rank.get(b.item.slug)
      if (left !== undefined && right !== undefined) return left - right
      if (left !== undefined) return -1
      if (right !== undefined) return 1
      return a.index - b.index
    })
    .map(entry => entry.item)
}

/** Discovered models plus custom ones, ordered, then grouped favourites, shown, hidden. Custom models are never hidden. */
export function buildModelList(input: {
  readonly discovered: readonly DiscoveredModel[]
  readonly preferences: HarnessModelPreferences
}): HarnessModelList {
  const { discovered, preferences } = input
  const hidden = new Set(preferences.hidden)
  const favorites = new Set(preferences.favorites)
  const known = new Set<string>()
  const base: Array<Omit<HarnessModelRow, 'group' | 'canMoveUp' | 'canMoveDown' | 'hidden' | 'favorite'>> = []
  const push = (slug: string, name: string, description: string | null, isCustom: boolean, unreported: boolean) => {
    if (known.has(slug)) return
    known.add(slug)
    base.push({ slug, name, description, isCustom, unreported })
  }
  for (const model of discovered) push(model.id, model.label || model.id, model.description ?? null, false, false)
  for (const model of preferences.customModels) push(model.slug, model.name ?? model.slug, null, true, false)
  for (const slug of preferences.favorites) push(slug, slug, null, false, true)
  const ordered = applyModelOrder(base, preferences.order)
  const withState = ordered.map(model => {
    const isHidden = !model.isCustom && hidden.has(model.slug)
    const favorite = favorites.has(model.slug)
    const group: HarnessModelGroup = favorite ? 'favorite' : isHidden ? 'hidden' : 'visible'
    return { ...model, hidden: isHidden, favorite, group }
  })
  const groups: HarnessModelGroup[] = ['favorite', 'visible', 'hidden']
  const rows = groups.flatMap(group => {
    const members = withState.filter(model => model.group === group)
    return members.map((model, index) => ({
      ...model,
      canMoveUp: group !== 'hidden' && index > 0,
      canMoveDown: group !== 'hidden' && index < members.length - 1,
    }))
  })
  return { rows, baseOrder: ordered.map(model => model.slug) }
}

export function filterModelRows(rows: readonly HarnessModelRow[], query: string): readonly HarnessModelRow[] {
  const needle = query.trim().toLowerCase()
  if (needle === '') return rows
  return rows.filter(row => row.name.toLowerCase().includes(needle) || row.slug.toLowerCase().includes(needle))
}

export const MODEL_FILTER_THRESHOLD = 8

/** Swaps `slug` with its neighbour inside its own group and returns the new full order. */
export function moveModel(list: HarnessModelList, slug: string, direction: -1 | 1): readonly string[] {
  const row = list.rows.find(candidate => candidate.slug === slug)
  if (!row) return list.baseOrder
  const group = list.rows.filter(candidate => candidate.group === row.group).map(candidate => candidate.slug)
  const neighbour = group[group.indexOf(slug) + direction]
  if (neighbour === undefined) return list.baseOrder
  const order = [...list.baseOrder]
  const from = order.indexOf(slug)
  const to = order.indexOf(neighbour)
  order[from] = neighbour
  order[to] = slug
  return order
}

export function toggleSlug(slugs: readonly string[], slug: string, present: boolean): string[] {
  const without = slugs.filter(candidate => candidate !== slug)
  return present ? [...without, slug] : without
}

/** Hides every discovered model, or shows them all when they are already all hidden. */
export function nextHiddenForBulk(list: HarnessModelList, hidden: readonly string[], hideAll: boolean): string[] {
  const builtIn = new Set(list.rows.filter(row => !row.isCustom && !row.unreported).map(row => row.slug))
  const kept = hidden.filter(slug => !builtIn.has(slug))
  return hideAll ? [...kept, ...builtIn] : kept
}

export interface ModelCounts {
  readonly total: number
  readonly shown: number
  readonly hidden: number
  readonly favorites: number
  readonly custom: number
}

export function modelCounts(list: HarnessModelList): ModelCounts {
  const rows = list.rows.filter(row => !row.unreported)
  const hidden = rows.filter(row => row.hidden).length
  return {
    total: rows.length,
    shown: rows.length - hidden,
    hidden,
    favorites: list.rows.filter(row => row.favorite).length,
    custom: rows.filter(row => row.isCustom).length,
  }
}

export function modelCountsLabel(counts: ModelCounts): string {
  const parts = [`${counts.shown} of ${counts.total} shown`]
  if (counts.favorites > 0) parts.push(`${counts.favorites} favorite${counts.favorites === 1 ? '' : 's'}`)
  if (counts.custom > 0) parts.push(`${counts.custom} custom`)
  return parts.join(', ')
}

export type CustomModelCheck =
  { readonly ok: true; readonly model: HarnessCustomModel } | { readonly ok: false; readonly message: string }

/** Validates a custom model. `taken` holds every slug already listed (discovered and custom); `editing` is exempt. */
export function checkCustomModel(
  input: { readonly slug: string; readonly name: string },
  taken: ReadonlySet<string>,
  editing: string | null,
): CustomModelCheck {
  const slug = input.slug.trim()
  const name = input.name.trim()
  if (slug === '') return { ok: false, message: 'Enter a model slug.' }
  if (slug.length > HARNESS_SETTINGS_LIMITS.modelSlug)
    return { ok: false, message: `Model slugs are limited to ${HARNESS_SETTINGS_LIMITS.modelSlug} characters.` }
  if (slug.includes('\0')) return { ok: false, message: 'Model slugs cannot contain NUL characters.' }
  if (name.length > HARNESS_SETTINGS_LIMITS.modelName)
    return { ok: false, message: `Names are limited to ${HARNESS_SETTINGS_LIMITS.modelName} characters.` }
  if (slug !== editing && taken.has(slug)) return { ok: false, message: `"${slug}" is already in the list.` }
  return { ok: true, model: name === '' || name === slug ? { slug } : { slug, name } }
}

/** Adds a custom model, or replaces the one named `editing`. */
export function upsertCustomModel(
  models: readonly HarnessCustomModel[],
  model: HarnessCustomModel,
  editing: string | null,
): HarnessCustomModel[] {
  if (editing === null) return [...models, model]
  return models.map(candidate => (candidate.slug === editing ? model : candidate))
}

export function removeCustomModel(models: readonly HarnessCustomModel[], slug: string): HarnessCustomModel[] {
  return models.filter(candidate => candidate.slug !== slug)
}
