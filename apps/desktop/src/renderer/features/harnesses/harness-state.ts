import type { CoachHarnessRow } from '@watchtower/shared/schemas/agents'
import {
  type HarnessDriver,
  harnessDriverInfo,
  type HarnessInstanceId,
  isHarnessKind,
} from '@watchtower/shared/schemas/harness-drivers'
import type {
  HarnessMaintenanceRow,
  HarnessUpdateState,
  HarnessVersionAdvisory,
} from '@watchtower/shared/schemas/harness-maintenance'
import {
  HARNESS_KINDS,
  type HarnessCustomModel,
  type HarnessInstanceView,
  type HarnessKind,
  type HarnessSettingsView,
  listHarnessInstances,
} from '@watchtower/shared/schemas/harness-settings'

import { acpRegistryIconUrlForAgent } from '@/renderer/features/harnesses/acp-registry-icon-url'

/** Display name of each Harness kind before the user renames it (the driver catalog label). */
export const HARNESS_DEFAULT_NAMES: Record<HarnessKind, string> = Object.fromEntries(
  HARNESS_KINDS.map(kind => [kind, harnessDriverInfo(kind).label]),
) as Record<HarnessKind, string>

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

// ── Models ───────────────────────────────────────────────────────────────────

/** A Harness Instance's model preferences: what the Providers page edits and the model picker applies. */
export interface HarnessModelPreferences {
  readonly hidden: readonly string[]
  readonly favorites: readonly string[]
  readonly order: readonly string[]
  readonly customModels: readonly HarnessCustomModel[]
}
