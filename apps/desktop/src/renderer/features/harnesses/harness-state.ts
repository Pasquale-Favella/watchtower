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

export const HARNESS_DEFAULT_NAMES: Record<HarnessKind, string> = Object.fromEntries(
  HARNESS_KINDS.map(kind => [kind, harnessDriverInfo(kind).label]),
) as Record<HarnessKind, string>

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

/** Settings, lifecycle row and maintenance row merged. */
export interface HarnessInstanceItem {
  readonly instanceId: HarnessInstanceId
  readonly driver: HarnessDriver
  /** Its id equals the driver kind. Reset applies to it, delete to the others. */
  readonly isDefault: boolean
  /** Before the user renames the instance. */
  readonly defaultName: string
  readonly displayName: string
  readonly accentColor: string | null
  readonly badgeLabel: string | null
  readonly enabled: boolean
  /**
   * The lifecycle probe has a row for it. A disabled one is never probed, but its row names the executable it would
   * run.
   */
  readonly detected: boolean
  readonly tone: HarnessTone
  readonly headline: string
  readonly detail: string | null
  readonly auth: HarnessAuthSummary | null
  readonly version: string | null
  readonly binaryPath: string | null
  readonly advisory: HarnessVersionAdvisory | null
  readonly updateAvailable: boolean
  /** Detected, enabled, behind, and Watchtower can run the update. */
  readonly canUpdate: boolean
  readonly updateState: HarnessUpdateState | null
  readonly checkedAt: string | null
  /** Undefined for a default instance nobody has edited. */
  readonly settings: HarnessInstanceView | undefined
}

/** What the sidebar update flow and "Update all" address. */
export type HarnessEntry = HarnessInstanceItem & { readonly driver: HarnessKind; readonly kind: HarnessKind }

export interface HarnessEntryInputs {
  readonly settings: HarnessSettingsView | null
  /** Null until the first snapshot. */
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

/** The sidebar and "Update all" address these by kind. */
export function mergeHarnessEntries(inputs: HarnessEntryInputs): HarnessEntry[] {
  return mergeHarnessInstances(inputs).flatMap(item =>
    item.isDefault && isHarnessKind(item.driver) ? [{ ...item, driver: item.driver, kind: item.driver }] : [],
  )
}

/** Instances that were not found sink to the end; the others keep their order. */
export function sortHarnessInstances<T extends Pick<HarnessInstanceItem, 'tone'>>(items: readonly T[]): T[] {
  return [
    ...items.filter(item => item.tone !== 'not-installed'),
    ...items.filter(item => item.tone === 'not-installed'),
  ]
}

export interface ProviderVisibility {
  /** The instance a deep link asked for: shown even when it is not set up. */
  readonly focusId: string | null
  /** Drivers whose Managed Runtime is installed on disk. */
  readonly managedRuntimeDrivers: ReadonlySet<HarnessDriver>
}

type ProviderVisibilityFields = Pick<
  HarnessInstanceItem,
  'instanceId' | 'driver' | 'isDefault' | 'enabled' | 'detected' | 'settings'
>

/** What switching a default off leaves behind: only `enabled: false`, no configuration worth listing. */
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
 * Antigravity starts disabled, so it needs its managed runtime or a stored setting. Add provider offers every driver
 * hidden here.
 */
export function isProviderShown(item: ProviderVisibilityFields, visibility: ProviderVisibility): boolean {
  if (item.instanceId === visibility.focusId || visibility.managedRuntimeDrivers.has(item.driver)) return true
  if (item.settings !== undefined) return item.detected || !isToggledOffDefault(item)
  return item.detected && item.enabled
}

export function visibleHarnessInstances<T extends ProviderVisibilityFields>(
  items: readonly T[],
  visibility: ProviderVisibility,
): T[] {
  return items.filter(item => isProviderShown(item, visibility))
}

/** Falls back to the first detected instance, then the first one. */
export function resolveSelectedInstanceId(
  selected: string | null,
  items: readonly Pick<HarnessInstanceItem, 'instanceId' | 'tone'>[],
): HarnessInstanceId | null {
  if (selected !== null && items.some(item => item.instanceId === selected)) return selected
  return (items.find(item => item.tone !== 'not-installed') ?? items[0])?.instanceId ?? null
}

/** Only plain versions get the `v` prefix. */
export function formatVersionLabel(version: string | null | undefined): string | null {
  if (!version) return null
  return /^\d/.test(version) ? `v${version}` : version
}

const EMAIL_PATTERN = /[^\s@]+@[^\s@]+\.[^\s@]+/

/** Null unless the instance runs a registry agent. */
export function instanceIconUrl(item: Pick<HarnessInstanceItem, 'driver' | 'settings'>): string | null {
  const config = item.settings?.config
  if (item.driver !== 'acp-registry' || config?.source === 'local') return null
  return acpRegistryIconUrlForAgent(config?.agentId)
}

/** `jane@example.com` becomes `j•••@e•••.com`. */
export function maskEmail(email: string): string {
  const at = email.indexOf('@')
  const local = email.slice(0, at)
  const domain = email.slice(at + 1)
  const dot = domain.lastIndexOf('.')
  return `${local.slice(0, 1)}•••@${domain.slice(0, 1)}•••${dot >= 0 ? domain.slice(dot) : ''}`
}

/** Null when the label names no email address. */
export function splitAuthEmail(label: string): { prefix: string; email: string; suffix: string } | null {
  const match = EMAIL_PATTERN.exec(label)
  if (!match) return null
  return { prefix: label.slice(0, match.index), email: match[0], suffix: label.slice(match.index + match[0].length) }
}

/** Edited on the Providers page, applied by the model picker. */
export interface HarnessModelPreferences {
  readonly hidden: readonly string[]
  readonly favorites: readonly string[]
  readonly order: readonly string[]
  readonly customModels: readonly HarnessCustomModel[]
}
