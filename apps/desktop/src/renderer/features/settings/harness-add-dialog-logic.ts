import type { AcpRegistryAgent, AcpRegistrySearchInput } from '@watchtower/shared/schemas/acp-registry'
import { ACP_REGISTRY_LIMITS } from '@watchtower/shared/schemas/acp-registry'
import {
  DEFAULT_ANTIGRAVITY_AUTH_METHOD,
  type HarnessConfigFormField,
  harnessConfigFormFields,
} from '@watchtower/shared/schemas/harness-driver-config'
import {
  deriveAvailableInstanceId,
  FEATURED_HARNESS_DRIVERS,
  type HarnessDriver,
  type HarnessDriverInfo,
  harnessDriverInfo,
  type HarnessInstanceId,
  isDefaultInstanceId,
  MORE_HARNESS_DRIVERS,
  validateInstanceId,
} from '@watchtower/shared/schemas/harness-drivers'
import {
  type HarnessInstanceConfig,
  harnessInstanceConfigSchema,
  type HarnessInstanceEntry,
  type HarnessInstanceView,
} from '@watchtower/shared/schemas/harness-settings'
import * as Schema from 'effect/Schema'

import { type EnvironmentDraft, environmentDraftsToInput } from './harness-environment-drafts'
import { binaryPathIssue, isAccentColor, launchArgsIssue, normalizeLaunchArgs } from './harness-runtime-config'

/** The ACP driver behind registry agents and local ACP commands; it never appears in the driver grids. */
export const ACP_DRIVER: HarnessDriver = 'acp-registry'

/** Ids of the Provider step's two entry fields, so the wizard can move focus to the one a swap reveals. */
export const REGISTRY_SEARCH_INPUT_ID = 'add-harness-registry-search'
export const LOCAL_COMMAND_INPUT_ID = 'add-harness-command'

/** How long typing must pause before the ACP Registry is searched. */
export const REGISTRY_SEARCH_DEBOUNCE_MS = 300

// ── Steps ────────────────────────────────────────────────────────────────────

/** `standard`: a driver with a config form. `registry`: an ACP Registry agent, which ends on sign-in. `local`: a
 *  command the user typed, which ends on identity. */
export type WizardFlow = 'standard' | 'registry' | 'local'

export const WIZARD_STEPS: Readonly<Record<WizardFlow, readonly string[]>> = {
  standard: ['Provider', 'Identity', 'Config'],
  registry: ['Provider', 'Identity', 'Sign in'],
  local: ['Provider', 'Identity'],
}

export const PROVIDER_STEP = 0
export const IDENTITY_STEP = 1

export function wizardFlow(driver: HarnessDriver, localCommand: boolean): WizardFlow {
  if (driver !== ACP_DRIVER) return 'standard'
  return localCommand ? 'local' : 'registry'
}

/** The step that creates the instance: the last one, except that a registry agent creates it on the step before
 *  Sign in. */
export function creationStep(flow: WizardFlow): number {
  return flow === 'registry' ? IDENTITY_STEP : WIZARD_STEPS[flow].length - 1
}

export const wizardFeaturedDrivers = (): ReadonlyArray<HarnessDriverInfo> =>
  FEATURED_HARNESS_DRIVERS.filter(info => info.driver !== ACP_DRIVER)
export const wizardMoreDrivers = (): ReadonlyArray<HarnessDriverInfo> =>
  MORE_HARNESS_DRIVERS.filter(info => info.driver !== ACP_DRIVER)

// ── Navigation ───────────────────────────────────────────────────────────────

export type WizardNavigation =
  | { readonly kind: 'navigate'; readonly step: number }
  | { readonly kind: 'blocked'; readonly step: number; readonly error: string }

/** Moving forward past `step` needs `error` to be null. */
export interface WizardGate {
  readonly step: number
  readonly error: string | null
}

/**
 * Resolves a request to move to `requestedStep`. The target is clamped to the steps that exist. Moving forward past
 * a gate whose error is set stays on the gate's step and reports the error; going back is always allowed.
 */
export function resolveWizardNavigation(
  currentStep: number,
  requestedStep: number,
  stepCount: number,
  gates: readonly WizardGate[],
): WizardNavigation {
  const lastStep = Math.max(0, stepCount - 1)
  const target = Math.max(0, Math.min(lastStep, requestedStep))
  const blocking = [...gates]
    .sort((left, right) => left.step - right.step)
    .find(gate => gate.error !== null && currentStep <= gate.step && target > gate.step)
  if (blocking?.error) return { kind: 'blocked', step: Math.min(blocking.step, lastStep), error: blocking.error }
  return { kind: 'navigate', step: target }
}

// ── Identity ─────────────────────────────────────────────────────────────────

export interface IdentityDraft {
  readonly label: string
  /** A `#rrggbb` colour, or '' for none. */
  readonly accentColor: string
  /** The id the user typed; null follows the label. */
  readonly instanceIdOverride: string | null
}

const EMPTY_IDENTITY: IdentityDraft = { label: '', accentColor: '', instanceIdOverride: null }

export function getIdentityDraft(drafts: Readonly<Record<string, IdentityDraft>>, driver: string): IdentityDraft {
  return drafts[driver] ?? EMPTY_IDENTITY
}

export function updateIdentityDraft(
  drafts: Readonly<Record<string, IdentityDraft>>,
  driver: string,
  update: Partial<IdentityDraft>,
): Record<string, IdentityDraft> {
  return { ...drafts, [driver]: { ...getIdentityDraft(drafts, driver), ...update } }
}

/** The lowercase `#rrggbb` form of a valid colour, otherwise null. */
export function normalizeAccentColor(value: string): string | null {
  const color = value.trim()
  return isAccentColor(color) ? color.toLowerCase() : null
}

/** The first free id built from the driver kind: the kind itself, then `<kind>_2`, `<kind>_3`. */
export function fallbackInstanceId(driver: HarnessDriver, existing: ReadonlySet<string>): HarnessInstanceId {
  if (!existing.has(driver)) return driver
  for (let suffix = 2; ; suffix += 1) {
    const candidate = `${driver}_${suffix}`
    if (!existing.has(candidate)) return candidate
  }
}

/**
 * The id offered while the user has not typed one: derived from the label, or from the driver kind while the label
 * is empty, unchanged from the driver's own name or has no usable characters. Never a taken id.
 */
export function suggestInstanceId(
  driver: HarnessDriver,
  label: string,
  existing: ReadonlySet<string>,
): HarnessInstanceId {
  const name = label.trim()
  if (name === '' || name.toLowerCase() === harnessDriverInfo(driver).label.toLowerCase())
    return fallbackInstanceId(driver, existing)
  return deriveAvailableInstanceId(driver, name, existing) || fallbackInstanceId(driver, existing)
}

/**
 * The ids a new `driver` instance must not take: every stored instance, every default instance the Providers list
 * shows, and the default ids of other drivers. The driver's own default id stays free while the list hides that
 * default (not detected, and not stored or only switched off), so choosing the driver sets up, or re-enables, that
 * default instead of adding an extra `<kind>_2`.
 */
export function wizardIdsInUse(
  driver: HarnessDriver,
  entries: ReadonlyArray<Pick<HarnessInstanceEntry<HarnessInstanceView>, 'instanceId' | 'stored'>>,
  shownIds: ReadonlySet<string>,
): ReadonlySet<string> {
  return new Set(
    entries
      .filter(
        entry =>
          shownIds.has(entry.instanceId) ||
          (!isDriverDefaultInstance(driver, entry.instanceId) &&
            (entry.stored || isDefaultInstanceId(entry.instanceId))),
      )
      .map(entry => entry.instanceId),
  )
}

/** True when `instanceId` is the default instance of `driver`, which `create` refuses (it is synthesized) and
 *  `upsert` materializes. */
export function isDriverDefaultInstance(driver: HarnessDriver, instanceId: string): boolean {
  return isDefaultInstanceId(instanceId) && instanceId === driver
}

/** Null when `instanceId` is valid and free, otherwise a fixed reason. */
export function instanceIdIssue(instanceId: string, existing: ReadonlySet<string>): string | null {
  return (
    validateInstanceId(instanceId) ?? (existing.has(instanceId) ? 'An instance with this id already exists.' : null)
  )
}

// ── ACP Registry ─────────────────────────────────────────────────────────────

/** Registry agents that are the same agent as a driver of their own; the wizard lists those as drivers. */
export const FIRST_CLASS_REGISTRY_AGENT_IDS: ReadonlySet<string> = new Set(
  [...FEATURED_HARNESS_DRIVERS, ...MORE_HARNESS_DRIVERS].flatMap(info => info.acpRegistryAgentIds ?? []),
)

export function selectableRegistryAgents(agents: readonly AcpRegistryAgent[]): readonly AcpRegistryAgent[] {
  return agents.filter(agent => !FIRST_CLASS_REGISTRY_AGENT_IDS.has(agent.id))
}

/** An empty query lists every agent. */
export function registrySearchRequest(text: string): AcpRegistrySearchInput {
  const query = text.trim().slice(0, ACP_REGISTRY_LIMITS.queryLength)
  return query === '' ? { query: '', limit: ACP_REGISTRY_LIMITS.maxAgents } : { query }
}

/** The ACP Registry agent an instance runs, or null for any other instance (including a local command). */
function registryAgentIdOf(entry: HarnessInstanceEntry<HarnessInstanceView>): string | null {
  const config = entry.instance.config
  return entry.driver === ACP_DRIVER && config?.source !== 'local' ? (config?.agentId ?? null) : null
}

/** True when a registry agent (not a local command) with this id is already configured. */
export function isConfiguredRegistryAgent(
  entries: ReadonlyArray<HarnessInstanceEntry<HarnessInstanceView>>,
  agentId: string,
): boolean {
  return entries.some(entry => registryAgentIdOf(entry) === agentId)
}

/**
 * The registry agent whose managed files become unused when `instanceId` goes away: the agent that instance runs,
 * unless another instance runs it too. Null for any other instance. Main refuses to uninstall an agent in use, so a
 * stale answer is harmless.
 */
export function registryAgentToRelease(
  entries: ReadonlyArray<HarnessInstanceEntry<HarnessInstanceView>>,
  instanceId: string,
): string | null {
  const target = entries.find(entry => entry.instanceId === instanceId)
  const agentId = target === undefined ? null : registryAgentIdOf(target)
  if (agentId === null) return null
  return isConfiguredRegistryAgent(
    entries.filter(entry => entry.instanceId !== instanceId),
    agentId,
  )
    ? null
    : agentId
}

/** What the Add button says while a registry agent is being fetched: a download for a binary, else an install. */
export function registryProgressLabel(distribution: AcpRegistryAgent['distribution']): string {
  return distribution === 'binary' ? 'Downloading' : 'Preparing'
}

/** Why the Provider step cannot continue for an ACP choice, or null. */
export function acpSelectionIssue(
  flow: WizardFlow,
  choice: { readonly agentId: string | null; readonly commandPath: string },
): string | null {
  if (flow === 'local') return choice.commandPath.trim() === '' ? 'Enter the executable to run.' : null
  if (flow === 'registry')
    return choice.agentId === null ? 'Choose an agent from the ACP Registry, or configure one.' : null
  return null
}

// ── Config form ──────────────────────────────────────────────────────────────

/** Config values as typed into the form. Arguments are one per line; a switch is 'true' or ''. */
export type ConfigDraft = Readonly<Record<string, string>>

export function setConfigValue(draft: ConfigDraft, key: string, value: string): ConfigDraft {
  const rest = Object.fromEntries(Object.entries(draft).filter(([name]) => name !== key))
  return value === '' ? rest : { ...rest, [key]: value }
}

const ANTIGRAVITY_KEY_METHODS: ReadonlySet<string> = new Set(['gemini-api-key', 'agent-platform'])
const ANTIGRAVITY_GCP_METHODS: ReadonlySet<string> = new Set(['oauth-business', 'agent-platform'])

/** The driver's config fields the wizard shows: hidden fields are left out, secrets only when they can be stored
 *  encrypted, and Antigravity's key and project fields only for the sign-in methods that use them. */
export function visibleConfigFields(
  driver: HarnessDriver,
  draft: ConfigDraft,
  encryptionAvailable: boolean,
): ReadonlyArray<HarnessConfigFormField> {
  const method = draft['authMethod'] ?? DEFAULT_ANTIGRAVITY_AUTH_METHOD
  return harnessConfigFormFields(driver).filter(field => {
    if (field.hidden) return false
    if (field.secret && !encryptionAvailable) return false
    if (driver !== 'antigravity') return true
    if (field.key === 'apiKey') return ANTIGRAVITY_KEY_METHODS.has(method)
    if (field.key === 'gcpProject' || field.key === 'gcpLocation') return ANTIGRAVITY_GCP_METHODS.has(method)
    return true
  })
}

const PATH_KEYS: ReadonlySet<string> = new Set(['binaryPath', 'homePath', 'commandPath'])
const isInstanceConfig = Schema.is(harnessInstanceConfigSchema)

export interface BuildInstanceInput {
  readonly flow: WizardFlow
  readonly driver: HarnessDriver
  readonly label: string
  readonly accentColor: string
  readonly config: ConfigDraft
  readonly encryptionAvailable: boolean
  /** The chosen ACP Registry agent (registry flow). */
  readonly agentId: string | null
  /** The typed command (local flow). */
  readonly local: { readonly commandPath: string; readonly argsText: string }
  /** Environment variables of a local command, as edited. */
  readonly environment: ReadonlyArray<EnvironmentDraft>
}

/** The Provider-step control a local command's failure belongs to. */
export type LocalCommandField = 'commandPath' | 'args' | 'environment'

export type BuildInstanceResult =
  | { readonly ok: true; readonly instance: HarnessInstanceConfig }
  | { readonly ok: false; readonly message: string; readonly field?: LocalCommandField }

const fail = (message: string, field?: LocalCommandField): BuildInstanceResult =>
  field === undefined ? { ok: false, message } : { ok: false, message, field }

function standardConfig(
  input: BuildInstanceInput,
): { readonly ok: true; readonly config: Record<string, unknown> } | { readonly ok: false; readonly message: string } {
  const config: Record<string, unknown> = {}
  for (const field of visibleConfigFields(input.driver, input.config, input.encryptionAvailable)) {
    const raw = input.config[field.key] ?? ''
    if (field.control === 'args') {
      const lines = raw.split('\n')
      const issue = launchArgsIssue(lines)
      if (issue) return { ok: false, message: issue }
      const args = normalizeLaunchArgs(lines)
      if (args.length > 0) config[field.key] = args
    } else if (field.control === 'switch') {
      if (raw === 'true') config[field.key] = true
    } else {
      const value = raw.trim()
      if (value === '') continue
      const issue = PATH_KEYS.has(field.key) ? binaryPathIssue(value) : null
      if (issue) return { ok: false, message: issue }
      config[field.key] = value
    }
  }
  if (input.driver === 'antigravity') {
    const method = input.config['authMethod'] ?? DEFAULT_ANTIGRAVITY_AUTH_METHOD
    if (method === 'oauth-business' && config['gcpProject'] === undefined)
      return { ok: false, message: 'Enter the GCP project for Gemini Enterprise.' }
  }
  return { ok: true, config }
}

/** Validates the wizard's drafts and builds the instance `create` writes. */
export function buildHarnessInstance(input: BuildInstanceInput): BuildInstanceResult {
  let config: Record<string, unknown> = {}
  let environment: ReturnType<typeof environmentDraftsToInput> = { ok: true, environment: [] }
  if (input.flow === 'standard') {
    const built = standardConfig(input)
    if (!built.ok) return fail(built.message)
    config = built.config
  } else if (input.flow === 'registry') {
    if (input.agentId === null) return fail('Choose an agent from the ACP Registry.')
    config = { source: 'registry', agentId: input.agentId, distribution: 'auto' }
  } else {
    const commandPath = input.local.commandPath.trim()
    if (commandPath === '') return fail('Enter the executable to run.', 'commandPath')
    const pathIssue = binaryPathIssue(commandPath)
    if (pathIssue) return fail(pathIssue, 'commandPath')
    const lines = input.local.argsText.split('\n')
    const argsIssue = launchArgsIssue(lines)
    if (argsIssue) return fail(argsIssue, 'args')
    const args = normalizeLaunchArgs(lines)
    config = { source: 'local', commandPath, ...(args.length > 0 ? { commandArgs: args } : {}) }
    environment = environmentDraftsToInput(input.environment)
    if (!environment.ok) return fail(environment.message, 'environment')
  }
  const name = input.label.trim()
  const accent = normalizeAccentColor(input.accentColor)
  const candidate: Record<string, unknown> = {
    driver: input.driver,
    enabled: true,
    ...(name === '' ? {} : { displayName: name }),
    ...(accent === null ? {} : { accentColor: accent }),
    ...(Object.keys(config).length === 0 ? {} : { config }),
    ...(!environment.ok || environment.environment.length === 0 ? {} : { environment: environment.environment }),
  }
  return isInstanceConfig(candidate) ? { ok: true, instance: candidate } : fail('Some of these settings are not valid.')
}
