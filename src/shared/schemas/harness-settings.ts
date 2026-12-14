import * as Effect from 'effect/Effect'
import * as Schema from 'effect/Schema'
import * as SchemaTransformation from 'effect/SchemaTransformation'

import {
  HARNESS_REDACTED_VALUE,
  HARNESS_SETTINGS_LIMITS,
  harnessAccentColorSchema,
  harnessBinaryPathSchema,
  harnessConfigFields,
  type HarnessConfigKey,
  type HarnessCustomModel,
  harnessCustomModelListSchema,
  harnessCustomModelSchema,
  harnessDisplayNameSchema,
  harnessEncryptedValueSchema,
  harnessInstanceConfigInputSchema,
  type HarnessInstanceConfigView,
  harnessInstanceConfigViewSchema,
  harnessLaunchArgsSchema,
  harnessModelSlugListSchema,
  harnessModelSlugSchema,
  harnessRedactedValueSchema,
  harnessSecretConfigKeys,
  pickHarnessDriverConfig,
  type StoredHarnessInstanceConfig,
  storedHarnessInstanceConfigSchema,
  uniqueBy,
} from '@/shared/schemas/harness-driver-config.js'
import {
  DEFAULT_INSTANCE_DRIVERS,
  type HarnessDriver,
  harnessDriverSchema,
  type HarnessInstanceId,
  harnessInstanceIdSchema,
  isDefaultInstanceId,
  isHarnessDriver,
  resolveInstanceEnabled,
} from '@/shared/schemas/harness-drivers.js'

const isHarnessInstanceId = Schema.is(harnessInstanceIdSchema)

export {
  HARNESS_REDACTED_VALUE,
  HARNESS_SETTINGS_LIMITS,
  harnessAccentColorSchema,
  harnessBinaryPathSchema,
  type HarnessCustomModel,
  harnessCustomModelSchema,
  harnessDisplayNameSchema,
  harnessEncryptedValueSchema,
  harnessLaunchArgsSchema,
  harnessModelSlugSchema,
  harnessRedactedValueSchema,
} from '@/shared/schemas/harness-driver-config.js'
export {
  HARNESS_KINDS,
  type HarnessDriver,
  type HarnessInstanceId,
  type HarnessKind,
  harnessKindSchema,
} from '@/shared/schemas/harness-drivers.js'

/**
 * Harness Settings (ADR 0048, amended by ADR 0049): Harness Instances owned by main and persisted in
 * `<userData>/harness-settings.json`. Each instance names its driver and carries identity, enablement,
 * environment variables and a per-driver `config` (see `harness-driver-config.ts`).
 * A new secret (sensitive variable or secret config field) travels in plaintext only on the
 * `harnessSettings:update` request over the private local Electron RPC. Logs never include secrets.
 * Main encrypts them at rest with Electron safeStorage. Every read, update response and lifecycle event
 * replaces them with `{ redacted: true }`. Sending the marker back keeps the stored value.
 * Plain environment variables appear in views as entered.
 */

const noNul = Schema.makeFilter((value: string) => !value.includes('\0') || 'Must not contain a NUL character.')

export const harnessEnvironmentNameSchema = Schema.String.check(
  Schema.isMaxLength(HARNESS_SETTINGS_LIMITS.environmentName),
  Schema.makeFilter((value: string) => /^[A-Za-z_][A-Za-z0-9_]*$/.test(value) || 'Invalid environment variable name.'),
)
export const harnessEnvironmentValueSchema = Schema.String.check(
  Schema.isMaxLength(HARNESS_SETTINGS_LIMITS.environmentValue),
  noNul,
)

const plainVariableSchema = Schema.Struct({
  name: harnessEnvironmentNameSchema,
  sensitive: Schema.Literal(false),
  value: harnessEnvironmentValueSchema,
})
const sensitiveVariable = <S extends Schema.Top>(value: S) =>
  Schema.Struct({ name: harnessEnvironmentNameSchema, sensitive: Schema.Literal(true), value })

export const storedHarnessEnvironmentVariableSchema = Schema.Union([
  plainVariableSchema,
  sensitiveVariable(harnessEncryptedValueSchema),
])
export const harnessEnvironmentVariableViewSchema = Schema.Union([
  plainVariableSchema,
  sensitiveVariable(harnessRedactedValueSchema),
])
export const harnessEnvironmentVariableInputSchema = Schema.Union([
  plainVariableSchema,
  sensitiveVariable(Schema.Union([harnessEnvironmentValueSchema, harnessRedactedValueSchema])),
])
export type StoredHarnessEnvironmentVariable = typeof storedHarnessEnvironmentVariableSchema.Type
export type HarnessEnvironmentVariableView = typeof harnessEnvironmentVariableViewSchema.Type
export type HarnessEnvironmentVariableInput = typeof harnessEnvironmentVariableInputSchema.Type

const environmentList = <S extends Schema.Top & { readonly Type: { readonly name: string } }>(variable: S) =>
  Schema.Array(variable).check(
    Schema.isMaxLength(HARNESS_SETTINGS_LIMITS.environmentVariables),
    uniqueBy((entry: { readonly name: string }) => entry.name, 'Environment variable names must be unique.'),
  )

const instanceFields = <V extends Schema.Top & { readonly Type: { readonly name: string } }, C extends Schema.Top>(
  variable: V,
  config: C,
) => ({
  driver: harnessDriverSchema,
  displayName: Schema.optionalKey(harnessDisplayNameSchema),
  accentColor: Schema.optionalKey(harnessAccentColorSchema),
  /** Unset means the driver default (`resolveInstanceEnabled`). */
  enabled: Schema.optionalKey(Schema.Boolean),
  environment: Schema.optionalKey(environmentList(variable)),
  config: Schema.optionalKey(config),
})

/** Main-only instance: secrets are ciphertext. */
export const storedHarnessInstanceSchema = Schema.Struct(
  instanceFields(storedHarnessEnvironmentVariableSchema, storedHarnessInstanceConfigSchema),
)
export type StoredHarnessInstance = typeof storedHarnessInstanceSchema.Type
/** Renderer-safe instance: secrets are `{ redacted: true }`. */
export const harnessInstanceViewSchema = Schema.Struct(
  instanceFields(harnessEnvironmentVariableViewSchema, harnessInstanceConfigViewSchema),
)
export type HarnessInstanceView = typeof harnessInstanceViewSchema.Type
/** `HarnessInstanceConfig` as the renderer writes it: secrets are a new plaintext value or the marker. */
export const harnessInstanceConfigSchema = Schema.Struct(
  instanceFields(harnessEnvironmentVariableInputSchema, harnessInstanceConfigInputSchema),
)
export type HarnessInstanceConfig = typeof harnessInstanceConfigSchema.Type

const instanceMap = <S extends Schema.Top>(instance: S) =>
  Schema.Record(harnessInstanceIdSchema, instance).check(
    Schema.makeFilter(
      (instances: Readonly<Record<string, unknown>>) =>
        Object.keys(instances).length <= HARNESS_SETTINGS_LIMITS.instances || 'Too many Harness instances.',
    ),
  )

/** Only instances the user edited or created are stored; default instances are synthesized. */
export const storedHarnessSettingsSchema = Schema.Struct({
  automaticUpdateChecks: Schema.Boolean,
  instances: instanceMap(storedHarnessInstanceSchema),
})
export type StoredHarnessSettings = typeof storedHarnessSettingsSchema.Type

export const harnessSettingsViewSchema = Schema.Struct({
  automaticUpdateChecks: Schema.Boolean,
  /** False when safeStorage cannot encrypt; the UI must not offer secrets then. */
  encryptionAvailable: Schema.Boolean,
  /** Stored instances only. Use `listHarnessInstances` to add the synthesized default instances. */
  instances: instanceMap(harnessInstanceViewSchema),
})
export type HarnessSettingsView = typeof harnessSettingsViewSchema.Type

export const DEFAULT_HARNESS_SETTINGS: StoredHarnessSettings = { automaticUpdateChecks: true, instances: {} }

const instancePatch = <const Tag extends string, F extends Schema.Struct.Fields>(tag: Tag, fields: F) =>
  Schema.Struct({ _tag: Schema.Literal(tag), instanceId: harnessInstanceIdSchema, ...fields })

/**
 * Renderer mutations. `create` fails with `duplicate-instance` when the id is stored or is a synthesized default;
 * `upsert` replaces the whole instance; `remove` deletes an extra instance or resets a default one.
 * The convenience patches edit one aspect of an instance (a default instance is materialized first);
 * `null` clears a field back to the default and an empty list clears a list.
 */
export const harnessSettingsMutationSchema = Schema.Union([
  instancePatch('create', { instance: harnessInstanceConfigSchema }),
  instancePatch('upsert', { instance: harnessInstanceConfigSchema }),
  instancePatch('remove', {}),
  instancePatch('set-enabled', { enabled: Schema.Boolean }),
  instancePatch('set-runtime', {
    binaryPath: Schema.NullOr(harnessBinaryPathSchema),
    launchArgs: Schema.NullOr(harnessLaunchArgsSchema),
  }),
  instancePatch('set-identity', {
    displayName: Schema.NullOr(harnessDisplayNameSchema),
    accentColor: Schema.NullOr(harnessAccentColorSchema),
  }),
  /** Replaces the whole list. A sensitive entry sent back as `{ redacted: true }` keeps its stored ciphertext. */
  instancePatch('set-environment', { environment: environmentList(harnessEnvironmentVariableInputSchema) }),
  instancePatch('set-custom-models', { customModels: harnessCustomModelListSchema }),
  instancePatch('set-model-preferences', {
    hidden: harnessModelSlugListSchema,
    favorites: harnessModelSlugListSchema,
    order: harnessModelSlugListSchema,
  }),
  Schema.Struct({ _tag: Schema.Literal('set-automatic-update-checks'), enabled: Schema.Boolean }),
])
export type HarnessSettingsMutation = typeof harnessSettingsMutationSchema.Type

// ── Instance listing ─────────────────────────────────────────────────────────

/** One Harness Instance as the UI and runtime see it: stored, or a synthesized default. */
export interface HarnessInstanceEntry<I extends { readonly driver: HarnessDriver; readonly enabled?: boolean }> {
  readonly instanceId: HarnessInstanceId
  readonly driver: HarnessDriver
  /** The driver's default instance (id equals the driver kind). Removing it resets it. */
  readonly isDefault: boolean
  /** False for a synthesized default that has never been edited. */
  readonly stored: boolean
  readonly enabled: boolean
  readonly instance: I
}

/**
 * Stored instances plus a synthesized `{ driver }` default for every driver that has one, defaults first in
 * driver order, then the extra instances in stored order.
 */
export function listHarnessInstances<I extends { readonly driver: HarnessDriver; readonly enabled?: boolean }>(
  instances: Readonly<Record<string, I>>,
): ReadonlyArray<HarnessInstanceEntry<I>> {
  const entry = (instanceId: string, instance: I, stored: boolean): HarnessInstanceEntry<I> => ({
    instanceId,
    driver: instance.driver,
    isDefault: isDefaultInstanceId(instanceId) && instance.driver === instanceId,
    stored,
    enabled: resolveInstanceEnabled(instance),
    instance,
  })
  const defaults = DEFAULT_INSTANCE_DRIVERS.map(driver => {
    const stored = Object.hasOwn(instances, driver) ? instances[driver] : undefined
    // Every field but `driver` is optional in each instance variant, so `{ driver }` is a valid instance.
    return stored ? entry(driver, stored, true) : entry(driver, { driver } as I, false)
  })
  const extras = Object.entries(instances)
    .filter(([instanceId]) => !(isDefaultInstanceId(instanceId) && DEFAULT_INSTANCE_DRIVERS.includes(instanceId)))
    .map(([instanceId, instance]) => entry(instanceId, instance, true))
  return [...defaults, ...extras]
}

/** The stored instance, or the synthesized default for a default instance id, or undefined. */
export function findHarnessInstance<I extends { readonly driver: HarnessDriver; readonly enabled?: boolean }>(
  instances: Readonly<Record<string, I>>,
  instanceId: string,
): I | undefined {
  if (Object.hasOwn(instances, instanceId)) return instances[instanceId]
  // See listHarnessInstances: `{ driver }` is a valid instance of every variant.
  return isDefaultInstanceId(instanceId) ? ({ driver: instanceId } as I) : undefined
}

// ── Forward-compatible file decoding and v1 migration ────────────────────────

const lenient = <S extends Schema.Top>(schema: S) =>
  Schema.optionalKey(schema.pipe(Schema.catchDecoding(() => Effect.succeedNone)))

/** Decodes an array keeping only valid entries (first wins on a duplicate key), capped at `max`. */
const lenientArray = <S extends Schema.Top>(item: S, max: number, key?: (value: S['Type']) => string) =>
  Schema.Array(Schema.Unknown).pipe(
    Schema.decodeTo(
      Schema.Array(Schema.toType(item)),
      SchemaTransformation.transform<ReadonlyArray<S['Type']>, ReadonlyArray<unknown>>({
        decode: values => {
          const seen = new Set<string>()
          const kept: Array<S['Type']> = []
          for (const value of values) {
            if (!Schema.is(item)(value)) continue
            const id = key?.(value)
            if (id !== undefined) {
              if (seen.has(id)) continue
              seen.add(id)
            }
            kept.push(value)
            if (kept.length >= max) break
          }
          return kept
        },
        encode: values => values,
      }),
    ),
  )

const lenientSlugList = lenient(
  lenientArray(harnessModelSlugSchema, HARNESS_SETTINGS_LIMITS.modelList, (slug: string) => slug),
)

const storedConfigFields = harnessConfigFields(harnessEncryptedValueSchema)
/** Each invalid config field is dropped on its own. Arguments are positional: an invalid list is dropped whole. */
const lenientConfigSchema = Schema.Struct({
  binaryPath: lenient(storedConfigFields.binaryPath.schema),
  launchArgs: lenient(storedConfigFields.launchArgs.schema),
  homePath: lenient(storedConfigFields.homePath.schema),
  authMethod: lenient(storedConfigFields.authMethod.schema),
  apiKey: lenient(storedConfigFields.apiKey.schema),
  gcpProject: lenient(storedConfigFields.gcpProject.schema),
  gcpLocation: lenient(storedConfigFields.gcpLocation.schema),
  source: lenient(storedConfigFields.source.schema),
  agentId: lenient(storedConfigFields.agentId.schema),
  commandPath: lenient(storedConfigFields.commandPath.schema),
  commandArgs: lenient(storedConfigFields.commandArgs.schema),
  authMethodId: lenient(storedConfigFields.authMethodId.schema),
  distribution: lenient(storedConfigFields.distribution.schema),
  customModels: lenient(
    lenientArray(
      harnessCustomModelSchema,
      HARNESS_SETTINGS_LIMITS.customModels,
      (model: HarnessCustomModel) => model.slug,
    ),
  ),
  hiddenModels: lenientSlugList,
  favoriteModels: lenientSlugList,
  modelOrder: lenientSlugList,
})

/** A stored instance of a known driver: each invalid field, list entry or duplicate is dropped on its own. */
export const lenientHarnessInstanceSchema = Schema.Struct({
  driver: harnessDriverSchema,
  enabled: lenient(Schema.Boolean),
  displayName: lenient(harnessDisplayNameSchema),
  accentColor: lenient(harnessAccentColorSchema),
  environment: lenient(
    lenientArray(
      storedHarnessEnvironmentVariableSchema,
      HARNESS_SETTINGS_LIMITS.environmentVariables,
      (entry: StoredHarnessEnvironmentVariable) => entry.name,
    ),
  ),
  config: lenient(lenientConfigSchema),
})
const decodeUnknownOptionLenientHarnessInstance = Schema.decodeUnknownOption(lenientHarnessInstanceSchema)

const recordOrEmpty = Schema.Record(Schema.String, Schema.Unknown).pipe(
  Schema.withDecodingDefault(Effect.succeed({})),
  Schema.catchDecoding(() => Effect.succeedSome({})),
)

/** The persisted file. Unknown top-level keys are ignored. Version 1 kept one entry per kind in `harnesses`. */
export const harnessSettingsFileSchema = Schema.Struct({
  version: lenient(Schema.Number),
  automaticUpdateChecks: Schema.Boolean.pipe(
    Schema.withDecodingDefault(Effect.succeed(true)),
    Schema.catchDecoding(() => Effect.succeedSome(true)),
  ),
  instances: recordOrEmpty,
  harnesses: recordOrEmpty,
})
const decodeUnknownOptionHarnessSettingsFile = Schema.decodeUnknownOption(harnessSettingsFileSchema)

export const HARNESS_SETTINGS_FILE_VERSION = 2

export interface DecodedHarnessSettingsFile {
  readonly settings: StoredHarnessSettings
  /** Entries this build cannot decode (unknown driver, invalid id), preserved verbatim on the next write. */
  readonly unknownInstances: Readonly<Record<string, unknown>>
  /** True when the document was a version 1 file; the next save writes version 2. */
  readonly migrated: boolean
}

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value)

const V1_TOP_LEVEL_FIELDS = new Set(['enabled', 'displayName', 'accentColor', 'environment'])

/** A version 1 per-kind entry as a version 2 instance: identity fields stay top-level, the rest moves to config. */
function liftVersion1Entry(kind: string, entry: unknown): unknown {
  if (!isRecord(entry)) return entry
  const instance: Record<string, unknown> = { driver: kind }
  const config: Record<string, unknown> = {}
  for (const [key, value] of Object.entries(entry)) {
    if (V1_TOP_LEVEL_FIELDS.has(key)) instance[key] = value
    else config[key] = value
  }
  return Object.keys(config).length > 0 ? { ...instance, config } : instance
}

function hasContent(instance: StoredHarnessInstance): boolean {
  return Object.keys(instance).some(key => key !== 'driver')
}

/** Never fails: a malformed document decodes to defaults, a malformed entry to its valid remainder. */
export function decodeHarnessSettingsFile(input: unknown): DecodedHarnessSettingsFile {
  const file = decodeUnknownOptionHarnessSettingsFile(input)
  if (file._tag === 'None') return { settings: DEFAULT_HARNESS_SETTINGS, unknownInstances: {}, migrated: false }
  const { version, automaticUpdateChecks } = file.value
  const migrated = (version === undefined || version < 2) && Object.keys(file.value.instances).length === 0
  const raw = migrated
    ? Object.fromEntries(
        Object.entries(file.value.harnesses).map(([kind, entry]) => [kind, liftVersion1Entry(kind, entry)]),
      )
    : file.value.instances
  const instances: Record<string, StoredHarnessInstance> = {}
  const unknownInstances: Record<string, unknown> = {}
  for (const [instanceId, entry] of Object.entries(raw)) {
    const driver = isRecord(entry) ? entry['driver'] : undefined
    if (!isHarnessInstanceId(instanceId) || typeof driver !== 'string' || !isHarnessDriver(driver)) {
      unknownInstances[instanceId] = entry
      continue
    }
    const decoded = decodeUnknownOptionLenientHarnessInstance(entry)
    if (decoded._tag === 'None') {
      unknownInstances[instanceId] = entry
      continue
    }
    const { config, ...rest } = decoded.value
    const picked = config ? pickHarnessDriverConfig(driver, config) : undefined
    const instance: StoredHarnessInstance =
      picked && Object.keys(picked).length > 0 ? { ...rest, config: picked } : rest
    // An empty default instance is the same as no entry.
    if (isDefaultInstanceId(instanceId) && instance.driver === instanceId && !hasContent(instance)) continue
    instances[instanceId] = instance
  }
  return { settings: { automaticUpdateChecks, instances }, unknownInstances, migrated }
}

// ── Views ────────────────────────────────────────────────────────────────────

/** Replaces every secret (sensitive variables, secret config fields) with the redaction marker. */
export function toHarnessInstanceView(instance: StoredHarnessInstance): HarnessInstanceView {
  const { environment, config, ...rest } = instance
  const view: { -readonly [K in keyof HarnessInstanceView]: HarnessInstanceView[K] } = { ...rest }
  if (environment)
    view.environment = environment.map(variable =>
      variable.sensitive ? { name: variable.name, sensitive: true, value: HARNESS_REDACTED_VALUE } : variable,
    )
  if (config) view.config = redactConfig(instance.driver, config)
  return view
}

function redactConfig(driver: HarnessDriver, config: StoredHarnessInstanceConfig): HarnessInstanceConfigView {
  const secrets = new Set<HarnessConfigKey>(harnessSecretConfigKeys(driver))
  const entries = Object.entries(config).map(([key, value]) =>
    secrets.has(key as HarnessConfigKey) || key === 'apiKey' ? [key, HARNESS_REDACTED_VALUE] : [key, value],
  )
  // Secret keys now hold the marker; every other value is shared by the stored and view shapes.
  return Object.fromEntries(entries) as HarnessInstanceConfigView
}

export function toHarnessSettingsView(
  settings: StoredHarnessSettings,
  encryptionAvailable: boolean,
): HarnessSettingsView {
  const instances: Record<string, HarnessInstanceView> = {}
  for (const [instanceId, instance] of Object.entries(settings.instances))
    instances[instanceId] = toHarnessInstanceView(instance)
  return { automaticUpdateChecks: settings.automaticUpdateChecks, encryptionAvailable, instances }
}

// ── Convenience readers ──────────────────────────────────────────────────────

export interface HarnessModelPreferenceLists {
  readonly customModels: ReadonlyArray<HarnessCustomModel>
  readonly hidden: ReadonlyArray<string>
  readonly favorites: ReadonlyArray<string>
  readonly order: ReadonlyArray<string>
}

/** The instance's model preferences, empty lists when unset. */
export function harnessInstanceModelPreferences(
  instance:
    | {
        readonly config?: Pick<
          HarnessInstanceConfigView,
          'customModels' | 'hiddenModels' | 'favoriteModels' | 'modelOrder'
        >
      }
    | undefined,
): HarnessModelPreferenceLists {
  const config = instance?.config
  return {
    customModels: config?.customModels ?? [],
    hidden: config?.hiddenModels ?? [],
    favorites: config?.favoriteModels ?? [],
    order: config?.modelOrder ?? [],
  }
}
