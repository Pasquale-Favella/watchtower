import * as Schema from 'effect/Schema'

import { harnessArgumentsSchema } from '@/shared/schemas/harness-connections.js'
import type { HarnessDriver } from '@/shared/schemas/harness-drivers.js'

/**
 * Per-driver Harness Instance configuration (ADR 0049). Each driver declares the `config` fields it accepts as
 * a Schema struct whose keys carry a `harnessSettingsForm` annotation, so the Providers page renders the form
 * from the schema. Secret fields (`secret: true`) are stored as safeStorage ciphertext in main, shown to the
 * renderer as `{ redacted: true }` and accepted back either as a new plaintext value or as that marker.
 */

export const HARNESS_SETTINGS_LIMITS = {
  displayName: 64,
  binaryPath: 4096,
  environmentVariables: 64,
  environmentName: 128,
  environmentValue: 32 * 1024,
  ciphertext: 256 * 1024,
  customModels: 200,
  modelSlug: 256,
  modelName: 128,
  modelList: 500,
  instances: 128,
  secretValue: 16 * 1024,
  gcpProject: 128,
  gcpLocation: 64,
  acpAgentId: 128,
  authMethodId: 128,
} as const

const noNul = Schema.makeFilter((value: string) => !value.includes('\0') || 'Must not contain a NUL character.')
export const harnessBoundedTextSchema = (maxLength: number) =>
  Schema.String.check(Schema.isTrimmed(), Schema.isMinLength(1), Schema.isMaxLength(maxLength), noNul)
export const uniqueBy = <A>(key: (item: A) => string, message: string) =>
  Schema.makeFilter((items: ReadonlyArray<A>) => new Set(items.map(key)).size === items.length || message)

export const harnessDisplayNameSchema = harnessBoundedTextSchema(HARNESS_SETTINGS_LIMITS.displayName)
export const harnessAccentColorSchema = Schema.String.check(
  Schema.makeFilter((value: string) => /^#[0-9a-fA-F]{6}$/.test(value) || 'Must be a #rrggbb colour.'),
)
/** Absolute path or `~`-prefixed path; main expands `~` and validates the file at detection time. */
export const harnessBinaryPathSchema = harnessBoundedTextSchema(HARNESS_SETTINGS_LIMITS.binaryPath)
export const harnessLaunchArgsSchema = harnessArgumentsSchema
export const harnessModelSlugSchema = harnessBoundedTextSchema(HARNESS_SETTINGS_LIMITS.modelSlug)
export const harnessCustomModelSchema = Schema.Struct({
  slug: harnessModelSlugSchema,
  name: Schema.optionalKey(harnessBoundedTextSchema(HARNESS_SETTINGS_LIMITS.modelName)),
})
export type HarnessCustomModel = typeof harnessCustomModelSchema.Type

export const harnessCustomModelListSchema = Schema.Array(harnessCustomModelSchema).check(
  Schema.isMaxLength(HARNESS_SETTINGS_LIMITS.customModels),
  uniqueBy((model: HarnessCustomModel) => model.slug, 'Custom model slugs must be unique.'),
)
export const harnessModelSlugListSchema = Schema.Array(harnessModelSlugSchema).check(
  Schema.isMaxLength(HARNESS_SETTINGS_LIMITS.modelList),
  uniqueBy((slug: string) => slug, 'Model slugs must be unique.'),
)

/** safeStorage ciphertext, base64. Never leaves main. */
export const harnessEncryptedValueSchema = Schema.Struct({
  encrypted: Schema.String.check(
    Schema.isMinLength(1),
    Schema.isMaxLength(HARNESS_SETTINGS_LIMITS.ciphertext),
    Schema.makeFilter((value: string) => /^[A-Za-z0-9+/]+={0,2}$/.test(value) || 'Must be base64.'),
  ),
})
export const harnessRedactedValueSchema = Schema.Struct({ redacted: Schema.Literal(true) })
export const HARNESS_REDACTED_VALUE = { redacted: true } as const
/** A plaintext secret on its way to main. Only the write request carries it. */
export const harnessSecretValueSchema = Schema.String.check(
  Schema.isMinLength(1),
  Schema.isMaxLength(HARNESS_SETTINGS_LIMITS.secretValue),
  noNul,
)
export const harnessSecretInputSchema = Schema.Union([harnessSecretValueSchema, harnessRedactedValueSchema])

// ── Form annotations ─────────────────────────────────────────────────────────

export type HarnessSettingsFormControl = 'text' | 'password' | 'select' | 'switch' | 'textarea' | 'args'

export interface HarnessSettingsFormOption {
  readonly value: string
  readonly label: string
}

/** How the Providers page renders one config field. */
export interface HarnessSettingsFormAnnotation {
  readonly control: HarnessSettingsFormControl
  readonly label: string
  readonly description?: string | undefined
  readonly placeholder?: string | undefined
  /** Ascending render order within the driver's form. */
  readonly order: number
  /** Kept in config but not rendered by the generic form (model preferences, wizard-owned fields). */
  readonly hidden?: boolean | undefined
  /** `omit` removes the key when the field is emptied; `persist` keeps an explicit empty choice. */
  readonly clearWhenEmpty?: 'omit' | 'persist' | undefined
  /** Encrypted at rest and redacted on every read (control is then `password`). */
  readonly secret?: boolean | undefined
  readonly options?: ReadonlyArray<HarnessSettingsFormOption> | undefined
}

// ── Field value schemas ──────────────────────────────────────────────────────

export const ANTIGRAVITY_AUTH_METHODS = [
  { value: 'oauth-personal', label: 'Google account' },
  { value: 'oauth-business', label: 'Gemini Enterprise' },
  { value: 'gemini-api-key', label: 'Gemini API key' },
  { value: 'agent-platform', label: 'Agent Platform (Vertex AI)' },
] as const satisfies ReadonlyArray<HarnessSettingsFormOption>
export const antigravityAuthMethodSchema = Schema.Literals(ANTIGRAVITY_AUTH_METHODS.map(method => method.value))
export type AntigravityAuthMethod = typeof antigravityAuthMethodSchema.Type
export const DEFAULT_ANTIGRAVITY_AUTH_METHOD: AntigravityAuthMethod = 'oauth-personal'

export const ACP_AGENT_SOURCES = [
  { value: 'registry', label: 'ACP Registry' },
  { value: 'local', label: 'Local command' },
] as const satisfies ReadonlyArray<HarnessSettingsFormOption>
export const acpAgentSourceSchema = Schema.Literals(ACP_AGENT_SOURCES.map(source => source.value))
export type AcpAgentSource = typeof acpAgentSourceSchema.Type

export const ACP_DISTRIBUTION_PREFERENCES = ['auto', 'binary', 'npx', 'uvx'] as const
export const acpDistributionPreferenceSchema = Schema.Literals(ACP_DISTRIBUTION_PREFERENCES)
export type AcpDistributionPreference = typeof acpDistributionPreferenceSchema.Type

export const ACP_REGISTRY_AGENT_ID_PATTERN = /^[a-z0-9][a-z0-9._-]*$/
export const acpRegistryAgentIdSchema = Schema.String.check(
  Schema.isMinLength(1),
  Schema.isMaxLength(HARNESS_SETTINGS_LIMITS.acpAgentId),
  Schema.makeFilter((value: string) => ACP_REGISTRY_AGENT_ID_PATTERN.test(value) || 'Invalid ACP Registry agent id.'),
)

const gcpProjectSchema = harnessBoundedTextSchema(HARNESS_SETTINGS_LIMITS.gcpProject)
const gcpLocationSchema = harnessBoundedTextSchema(HARNESS_SETTINGS_LIMITS.gcpLocation)
const authMethodIdSchema = harnessBoundedTextSchema(HARNESS_SETTINGS_LIMITS.authMethodId)

/**
 * Every config key any driver accepts, unannotated. `secret` is the representation of secret fields:
 * ciphertext (stored), redaction marker (view) or plaintext-or-marker (input).
 */
export const harnessConfigFields = <S extends Schema.Top>(secret: S) => ({
  binaryPath: Schema.optionalKey(harnessBinaryPathSchema),
  launchArgs: Schema.optionalKey(harnessLaunchArgsSchema),
  /** Claude: CLAUDE_CONFIG_DIR. Codex: CODEX_HOME. */
  homePath: Schema.optionalKey(harnessBinaryPathSchema),
  authMethod: Schema.optionalKey(antigravityAuthMethodSchema),
  apiKey: Schema.optionalKey(secret),
  gcpProject: Schema.optionalKey(gcpProjectSchema),
  gcpLocation: Schema.optionalKey(gcpLocationSchema),
  source: Schema.optionalKey(acpAgentSourceSchema),
  agentId: Schema.optionalKey(acpRegistryAgentIdSchema),
  commandPath: Schema.optionalKey(harnessBinaryPathSchema),
  commandArgs: Schema.optionalKey(harnessArgumentsSchema),
  authMethodId: Schema.optionalKey(authMethodIdSchema),
  distribution: Schema.optionalKey(acpDistributionPreferenceSchema),
  customModels: Schema.optionalKey(harnessCustomModelListSchema),
  hiddenModels: Schema.optionalKey(harnessModelSlugListSchema),
  favoriteModels: Schema.optionalKey(harnessModelSlugListSchema),
  modelOrder: Schema.optionalKey(harnessModelSlugListSchema),
})

export const storedHarnessInstanceConfigSchema = Schema.Struct(harnessConfigFields(harnessEncryptedValueSchema))
export type StoredHarnessInstanceConfig = typeof storedHarnessInstanceConfigSchema.Type
export const harnessInstanceConfigViewSchema = Schema.Struct(harnessConfigFields(harnessRedactedValueSchema))
export type HarnessInstanceConfigView = typeof harnessInstanceConfigViewSchema.Type
export const harnessInstanceConfigInputSchema = Schema.Struct(harnessConfigFields(harnessSecretInputSchema))
export type HarnessInstanceConfigInput = typeof harnessInstanceConfigInputSchema.Type
export type HarnessConfigKey = keyof StoredHarnessInstanceConfig

// ── Per-driver form schemas ──────────────────────────────────────────────────

const field = <S extends Schema.Top>(schema: S, form: HarnessSettingsFormAnnotation) =>
  Schema.optionalKey(schema).annotateKey({ harnessSettingsForm: form })

const modelPreferenceFields = {
  customModels: field(harnessCustomModelListSchema, {
    control: 'textarea',
    label: 'Custom models',
    order: 90,
    hidden: true,
  }),
  hiddenModels: field(harnessModelSlugListSchema, {
    control: 'textarea',
    label: 'Hidden models',
    order: 91,
    hidden: true,
  }),
  favoriteModels: field(harnessModelSlugListSchema, {
    control: 'textarea',
    label: 'Favourite models',
    order: 92,
    hidden: true,
  }),
  modelOrder: field(harnessModelSlugListSchema, { control: 'textarea', label: 'Model order', order: 93, hidden: true }),
}

const binaryPathField = (command: string) =>
  field(harnessBinaryPathSchema, {
    control: 'text',
    label: 'Binary path',
    description: 'Absolute path to the executable. Leave empty to find it on PATH.',
    placeholder: command,
    order: 10,
    clearWhenEmpty: 'omit',
  })
const launchArgsField = field(harnessLaunchArgsSchema, {
  control: 'args',
  label: 'Launch arguments',
  description: 'Extra arguments passed when an Agent Session starts.',
  order: 30,
  clearWhenEmpty: 'omit',
})
const homePathField = (variable: string, placeholder: string, description: string) =>
  field(harnessBinaryPathSchema, {
    control: 'text',
    label: `${variable} path`,
    description,
    placeholder,
    order: 20,
    clearWhenEmpty: 'omit',
  })

const cliConfig = (command: string) =>
  Schema.Struct({ binaryPath: binaryPathField(command), launchArgs: launchArgsField, ...modelPreferenceFields })

export const claudeConfigSchema = Schema.Struct({
  binaryPath: binaryPathField('claude'),
  homePath: homePathField(
    'CLAUDE_CONFIG_DIR',
    '~/.claude',
    'A separate Claude home for this instance, such as a second account.',
  ),
  launchArgs: launchArgsField,
  ...modelPreferenceFields,
})
export const codexConfigSchema = Schema.Struct({
  binaryPath: binaryPathField('codex'),
  homePath: homePathField(
    'CODEX_HOME',
    '~/.codex',
    'A separate Codex home for this instance, such as a second account.',
  ),
  launchArgs: launchArgsField,
  ...modelPreferenceFields,
})

export const antigravityConfigSchema = Schema.Struct({
  authMethod: field(antigravityAuthMethodSchema, {
    control: 'select',
    label: 'Sign-in method',
    description: 'A Google account uses your subscription. An API key or Agent Platform bills usage.',
    order: 10,
    options: ANTIGRAVITY_AUTH_METHODS,
    clearWhenEmpty: 'omit',
  }),
  apiKey: field(harnessRedactedValueSchema, {
    control: 'password',
    label: 'API key',
    description: 'Gemini or Vertex AI express key. Stored encrypted on this device and never shown again.',
    placeholder: 'Optional',
    order: 20,
    secret: true,
    clearWhenEmpty: 'omit',
  }),
  gcpProject: field(gcpProjectSchema, {
    control: 'text',
    label: 'GCP project',
    description: 'Required for Gemini Enterprise. Agent Platform uses it when no API key is set.',
    placeholder: 'my-project-id',
    order: 30,
    clearWhenEmpty: 'omit',
  }),
  gcpLocation: field(gcpLocationSchema, {
    control: 'text',
    label: 'GCP location',
    description: 'Region for Gemini Enterprise or Agent Platform.',
    placeholder: 'us-central1',
    order: 40,
    clearWhenEmpty: 'omit',
  }),
  binaryPath: field(harnessBinaryPathSchema, {
    control: 'text',
    label: 'Binary path',
    description: 'A custom ACP executable. Leave empty to use the managed runtime.',
    placeholder: 'Automatic',
    order: 50,
    clearWhenEmpty: 'omit',
  }),
  ...modelPreferenceFields,
})

export const acpRegistryConfigSchema = Schema.Struct({
  source: field(acpAgentSourceSchema, {
    control: 'select',
    label: 'ACP source',
    order: 10,
    options: ACP_AGENT_SOURCES,
  }),
  agentId: field(acpRegistryAgentIdSchema, {
    control: 'text',
    label: 'Registry agent id',
    description: 'The agent identifier in the ACP Registry.',
    placeholder: 'agent-id',
    order: 20,
    clearWhenEmpty: 'persist',
  }),
  commandPath: field(harnessBinaryPathSchema, {
    control: 'text',
    label: 'Command',
    description: 'For a local agent, the executable to run. For a registry agent, overrides its executable.',
    placeholder: 'Registry default',
    order: 30,
    clearWhenEmpty: 'omit',
  }),
  commandArgs: field(harnessArgumentsSchema, {
    control: 'args',
    label: 'Command arguments',
    order: 40,
    hidden: true,
    clearWhenEmpty: 'omit',
  }),
  authMethodId: field(authMethodIdSchema, {
    control: 'text',
    label: 'Authentication method',
    description: 'Optional ACP authentication method id. By default the first agent-managed method is used.',
    placeholder: 'auto',
    order: 50,
    clearWhenEmpty: 'omit',
  }),
  distribution: field(acpDistributionPreferenceSchema, {
    control: 'select',
    label: 'Distribution',
    order: 60,
    hidden: true,
    options: ACP_DISTRIBUTION_PREFERENCES.map(value => ({ value, label: value })),
  }),
  ...modelPreferenceFields,
})

/** Renderer-view form schema per driver (secret fields typed as the redaction marker). */
export const HARNESS_DRIVER_CONFIG_SCHEMAS = {
  claude: claudeConfigSchema,
  codex: codexConfigSchema,
  opencode: cliConfig('opencode'),
  grok: cliConfig('grok'),
  gemini: cliConfig('gemini'),
  goose: cliConfig('goose'),
  qwen: cliConfig('qwen'),
  kimi: cliConfig('kimi'),
  copilot: cliConfig('copilot'),
  cline: cliConfig('cline'),
  'kilo-code': cliConfig('kilo-code'),
  cursor: cliConfig('cursor-agent'),
  droid: cliConfig('droid'),
  pi: cliConfig('pi-acp'),
  antigravity: antigravityConfigSchema,
  'acp-registry': acpRegistryConfigSchema,
} as const satisfies { readonly [D in HarnessDriver]: Schema.Struct<Schema.Struct.Fields> }

export interface HarnessConfigFormField extends HarnessSettingsFormAnnotation {
  readonly key: HarnessConfigKey
}

/** The driver's config keys with their form annotations, in render order. Hidden fields are included;
 *  callers filter on `hidden`. */
export function harnessConfigFormFields(driver: HarnessDriver): ReadonlyArray<HarnessConfigFormField> {
  const fields: Readonly<Record<string, Schema.Top>> = HARNESS_DRIVER_CONFIG_SCHEMAS[driver].fields
  return Object.entries(fields)
    .flatMap(([key, schema]) => {
      // Only `field` above writes this key, always with a HarnessSettingsFormAnnotation.
      const form = Schema.resolveAnnotationsKey(schema)?.['harnessSettingsForm'] as
        HarnessSettingsFormAnnotation | undefined
      return form ? [{ ...form, key: key as HarnessConfigKey }] : []
    })
    .sort((left, right) => left.order - right.order)
}

/** Config keys the driver accepts. Anything else is dropped when a config is stored. */
export function harnessConfigKeys(driver: HarnessDriver): ReadonlyArray<HarnessConfigKey> {
  return Object.keys(HARNESS_DRIVER_CONFIG_SCHEMAS[driver].fields) as HarnessConfigKey[]
}

/** Config keys whose values are secrets for this driver (encrypted at rest, redacted on reads). */
export function harnessSecretConfigKeys(driver: HarnessDriver): ReadonlyArray<HarnessConfigKey> {
  return harnessConfigFormFields(driver).flatMap(form => (form.secret ? [form.key] : []))
}

/** Keeps only the keys `driver` accepts. */
export function pickHarnessDriverConfig<C extends Partial<Record<HarnessConfigKey, unknown>>>(
  driver: HarnessDriver,
  config: C,
): C {
  const allowed = new Set<string>(harnessConfigKeys(driver))
  return Object.fromEntries(Object.entries(config).filter(([key]) => allowed.has(key))) as C
}
