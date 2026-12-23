import * as Schema from 'effect/Schema'

/**
 * A driver runs one kind of agent; an instance is one configured use of it (ADR 0049).
 * Renderer-safe: no secrets, no Node APIs.
 */

/** A test keeps this in sync with `harnessSpecs`. */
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
export type HarnessInstanceId = typeof harnessInstanceIdSchema.Type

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
  /** False lists the driver under the "More" section of Add provider. */
  readonly featured: boolean
  readonly badgeLabel?: string
  /** Unknown ids fall back to the neutral glyph. */
  readonly iconId: string
  /** False for drivers that exist only as user-created instances. */
  readonly hasDefaultInstance: boolean
  /** For instances whose `enabled` is unset. */
  readonly defaultEnabled: boolean
  readonly environmentFields?: ReadonlyArray<HarnessEnvironmentField>
  /** Model-name prefixes the driver glyph already conveys, such as "Claude ". */
  readonly modelFamilies?: ReadonlyArray<string>
  readonly docsUrl?: string
  /** The vendor's own commands, for a CLI the user installs and Harness Maintenance does not cover. */
  readonly cliCommands?: {
    readonly install: { readonly windows: string; readonly posix: string }
    readonly update: string
  }
  /** Registry agents that are this same agent, left out of the wizard's registry list. */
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
    docsUrl: 'https://antigravity.google/docs/cli/overview',
    cliCommands: {
      install: {
        windows: 'irm https://antigravity.google/cli/install.ps1 | iex',
        posix: 'curl -fsSL https://antigravity.google/cli/install.sh | bash',
      },
      update: 'agy update',
    },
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
export const FEATURED_HARNESS_DRIVERS: ReadonlyArray<HarnessDriverInfo> = catalogEntries.filter(info => info.featured)
export const MORE_HARNESS_DRIVERS: ReadonlyArray<HarnessDriverInfo> = catalogEntries.filter(info => !info.featured)
export const DEFAULT_INSTANCE_DRIVERS: ReadonlyArray<HarnessDriver> = HARNESS_DRIVERS.filter(
  driver => HARNESS_DRIVER_CATALOG[driver].hasDefaultInstance,
)

/** Equals the driver kind, so selections stored before instances existed keep routing. */
export function defaultInstanceIdForDriver(driver: HarnessDriver): HarnessInstanceId {
  return driver
}

export function isDefaultInstanceId(instanceId: string): instanceId is HarnessDriver {
  return isHarnessDriver(instanceId) && HARNESS_DRIVER_CATALOG[instanceId].hasDefaultInstance
}

/** Null when valid, otherwise a user-facing reason. */
export function validateInstanceId(instanceId: string): string | null {
  if (instanceId.length === 0) return 'Enter an instance id.'
  if (instanceId.length > HARNESS_INSTANCE_ID_MAX_LENGTH)
    return `Use at most ${HARNESS_INSTANCE_ID_MAX_LENGTH} characters.`
  if (!HARNESS_INSTANCE_ID_PATTERN.test(instanceId))
    return 'Start with a letter and use only letters, digits, "_" and "-".'
  return null
}

/** 48 characters, so `<driver>_<slug>` stays within the 64-character id cap. */
function slugifyLabel(label: string): string {
  return label
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '_')
    .replace(/^_+|_+$/g, '')
    .slice(0, 48)
}

/** Empty when the label has no usable characters. */
export function deriveInstanceId(driver: HarnessDriver, label: string): HarnessInstanceId {
  const slug = slugifyLabel(label)
  return slug ? `${driver}_${slug}` : ''
}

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

export function resolveInstanceEnabled(instance: {
  readonly driver: HarnessDriver
  readonly enabled?: boolean | undefined
}): boolean {
  return instance.enabled ?? HARNESS_DRIVER_CATALOG[instance.driver].defaultEnabled
}
