import * as Schema from 'effect/Schema'

/**
 * Harness Drivers and Harness Instances (ADR 0049). A Harness Driver is the integration that knows how to run
 * one kind of coding agent; a Harness Instance is one configured use of a driver, keyed by an instance id.
 * Every built-in driver except `acp-registry` has a default instance whose id equals the driver kind. It is
 * synthesized until the user edits it. Renderer-safe: no secrets, no Node APIs.
 */

/** The spec-backed Harness kinds (one detection spec each). Kept in sync with `harnessSpecs` by
 *  tests/harness-settings-schema.test.ts. */
export const HARNESS_KINDS = [
  'claude',
  'codex',
  'opencode',
  'grok',
  'gemini',
  'goose',
  'qwen',
  'kimi',
  'copilot',
  'cline',
  'kilo-code',
  'cursor',
  'droid',
  'pi',
] as const
export const harnessKindSchema = Schema.Literals(HARNESS_KINDS)
export type HarnessKind = typeof harnessKindSchema.Type
export const isHarnessKind = Schema.is(harnessKindSchema)

/** Every driver this build knows: the spec-backed kinds, Antigravity and external ACP agents. */
export const HARNESS_DRIVERS = [...HARNESS_KINDS, 'antigravity', 'acp-registry'] as const
export const harnessDriverSchema = Schema.Literals(HARNESS_DRIVERS)
export type HarnessDriver = typeof harnessDriverSchema.Type
export const isHarnessDriver = Schema.is(harnessDriverSchema)

export const HARNESS_INSTANCE_ID_MAX_LENGTH = 64
export const HARNESS_INSTANCE_ID_PATTERN = /^[a-zA-Z][a-zA-Z0-9_-]*$/
export const harnessInstanceIdSchema = Schema.String.check(
  Schema.isMaxLength(HARNESS_INSTANCE_ID_MAX_LENGTH),
  Schema.makeFilter(
    (value: string) =>
      HARNESS_INSTANCE_ID_PATTERN.test(value) ||
      'Must start with a letter and contain only letters, digits, "_" and "-".',
  ),
)
/** Instance ids are plain strings: a default instance id equals its driver kind. */
export type HarnessInstanceId = typeof harnessInstanceIdSchema.Type

/** A known environment variable the Add provider wizard and the instance page can offer as a field. */
export interface HarnessEnvironmentField {
  readonly name: string
  readonly label: string
  readonly description?: string
  readonly placeholder?: string
  readonly sensitive?: boolean
}

export interface HarnessDriverInfo {
  readonly driver: HarnessDriver
  readonly label: string
  /** False lists the driver under Add provider's "More" section instead of up front. */
  readonly featured: boolean
  /** A short tag shown beside the label, such as "Preview". */
  readonly badgeLabel?: string
  /** Key of the renderer glyph (`HarnessIcon`); unknown ids fall back to the neutral glyph. */
  readonly iconId: string
  /** False for drivers that only exist as user-created instances (`acp-registry`). */
  readonly hasDefaultInstance: boolean
  /** Enabled state of an instance whose `enabled` is unset. */
  readonly defaultEnabled: boolean
  readonly environmentFields?: ReadonlyArray<HarnessEnvironmentField>
  /** Model-name prefixes the driver glyph already shows, e.g. "Claude ". */
  readonly modelFamilies?: ReadonlyArray<string>
  readonly docsUrl?: string
  /** ACP Registry agent ids that are this same agent, left out of the wizard's registry list. */
  readonly acpRegistryAgentIds?: ReadonlyArray<string>
}

const cli = (
  driver: HarnessKind,
  label: string,
  featured: boolean,
  extra: Partial<Omit<HarnessDriverInfo, 'driver' | 'label' | 'featured'>> = {},
): HarnessDriverInfo => ({
  driver,
  label,
  featured,
  iconId: driver,
  hasDefaultInstance: true,
  defaultEnabled: true,
  ...extra,
})

/** The renderer-safe driver catalog, in Add provider order (featured first). */
export const HARNESS_DRIVER_CATALOG: { readonly [D in HarnessDriver]: HarnessDriverInfo } = {
  claude: cli('claude', 'Claude Code', true, {
    modelFamilies: ['Claude '],
    acpRegistryAgentIds: ['claude-acp'],
    docsUrl: 'https://docs.anthropic.com/en/docs/claude-code',
  }),
  codex: cli('codex', 'Codex', true, {
    modelFamilies: ['GPT-', 'GPT '],
    acpRegistryAgentIds: ['codex-acp'],
    docsUrl: 'https://developers.openai.com/codex/cli',
  }),
  cursor: cli('cursor', 'Cursor Agent', true, { docsUrl: 'https://docs.cursor.com/cli' }),
  grok: cli('grok', 'Grok Build', true, { modelFamilies: ['Grok '] }),
  opencode: cli('opencode', 'OpenCode', true, { docsUrl: 'https://opencode.ai/docs' }),
  antigravity: {
    driver: 'antigravity',
    label: 'Antigravity',
    featured: true,
    iconId: 'antigravity',
    hasDefaultInstance: true,
    defaultEnabled: false,
    modelFamilies: ['Gemini '],
    acpRegistryAgentIds: ['antigravity-acp'],
  },
  pi: cli('pi', 'Pi', true),
  'acp-registry': {
    driver: 'acp-registry',
    label: 'ACP agent',
    featured: true,
    iconId: 'acp-registry',
    hasDefaultInstance: false,
    defaultEnabled: true,
    docsUrl: 'https://agentclientprotocol.com',
  },
  gemini: cli('gemini', 'Gemini CLI', false, { modelFamilies: ['Gemini '] }),
  copilot: cli('copilot', 'GitHub Copilot CLI', false),
  goose: cli('goose', 'Goose', false),
  qwen: cli('qwen', 'Qwen Code', false, { modelFamilies: ['Qwen'] }),
  kimi: cli('kimi', 'Kimi CLI', false, { modelFamilies: ['Kimi '] }),
  cline: cli('cline', 'Cline', false),
  'kilo-code': cli('kilo-code', 'Kilo Code', false),
  droid: cli('droid', 'Droid', false),
}

export const harnessDriverInfo = (driver: HarnessDriver): HarnessDriverInfo => HARNESS_DRIVER_CATALOG[driver]

const catalogEntries = Object.values(HARNESS_DRIVER_CATALOG)
/** Add provider's up-front drivers, in catalog order. */
export const FEATURED_HARNESS_DRIVERS: ReadonlyArray<HarnessDriverInfo> = catalogEntries.filter(info => info.featured)
/** Add provider's "More" drivers, in catalog order. */
export const MORE_HARNESS_DRIVERS: ReadonlyArray<HarnessDriverInfo> = catalogEntries.filter(info => !info.featured)
/** Drivers whose default instance is synthesized, in `HARNESS_DRIVERS` order. */
export const DEFAULT_INSTANCE_DRIVERS: ReadonlyArray<HarnessDriver> = HARNESS_DRIVERS.filter(
  driver => HARNESS_DRIVER_CATALOG[driver].hasDefaultInstance,
)

/** The default instance id of a driver is its kind, so selections stored before instances keep routing. */
export function defaultInstanceIdForDriver(driver: HarnessDriver): HarnessInstanceId {
  return driver
}

/** True when `instanceId` names a driver's synthesized default instance. */
export function isDefaultInstanceId(instanceId: string): instanceId is HarnessDriver {
  return isHarnessDriver(instanceId) && HARNESS_DRIVER_CATALOG[instanceId].hasDefaultInstance
}

/** Null when valid, otherwise a fixed user-facing reason. */
export function validateInstanceId(instanceId: string): string | null {
  if (instanceId.length === 0) return 'Enter an instance id.'
  if (instanceId.length > HARNESS_INSTANCE_ID_MAX_LENGTH)
    return `Use at most ${HARNESS_INSTANCE_ID_MAX_LENGTH} characters.`
  if (!HARNESS_INSTANCE_ID_PATTERN.test(instanceId))
    return 'Start with a letter and use only letters, digits, "_" and "-".'
  return null
}

/** Slug limited to 48 characters so `<driver>_<slug>` stays within the 64-character id cap. */
function slugifyLabel(label: string): string {
  return label
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '_')
    .replace(/^_+|_+$/g, '')
    .slice(0, 48)
}

/** `<driver>_<slug of label>`, or "" when the label has no usable characters. */
export function deriveInstanceId(driver: HarnessDriver, label: string): HarnessInstanceId {
  const slug = slugifyLabel(label)
  return slug ? `${driver}_${slug}` : ''
}

/** `deriveInstanceId`, suffixed `_2`, `_3`, … until it is not in `existing`. */
export function deriveAvailableInstanceId(
  driver: HarnessDriver,
  label: string,
  existing: ReadonlySet<string>,
): HarnessInstanceId {
  const base = deriveInstanceId(driver, label)
  if (!base || !existing.has(base)) return base
  for (let suffix = 2; ; suffix += 1) {
    const suffixText = `_${suffix}`
    const candidate = `${base.slice(0, HARNESS_INSTANCE_ID_MAX_LENGTH - suffixText.length)}${suffixText}`
    if (!existing.has(candidate)) return candidate
  }
}

/** An instance's explicit `enabled` wins; otherwise the driver default (Antigravity starts disabled). */
export function resolveInstanceEnabled(instance: {
  readonly driver: HarnessDriver
  readonly enabled?: boolean | undefined
}): boolean {
  return instance.enabled ?? HARNESS_DRIVER_CATALOG[instance.driver].defaultEnabled
}
