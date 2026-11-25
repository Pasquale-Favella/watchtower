import * as Effect from 'effect/Effect'
import * as Schema from 'effect/Schema'
import * as SchemaTransformation from 'effect/SchemaTransformation'

import { harnessArgumentsSchema } from '@/shared/schemas/harness-connections.js'

/**
 * Harness Settings (ADR 0048): per-Harness-kind configuration owned by main and persisted in
 * `<userData>/harness-settings.json`.
 * A new sensitive value travels in plaintext only on the `harnessSettings:update` request over the
 * private local Electron RPC. The request never crosses a network. Logs never include sensitive values.
 * Main encrypts them at rest with Electron safeStorage. Every read, update response, and lifecycle event
 * replaces them with `{ redacted: true }`. Sending the marker back keeps the stored value.
 * Plain environment variables appear in views as entered.
 */

/** The drivable Harness kinds. Kept in sync with `harnessSpecs` by tests/harness-settings-schema.test.ts. */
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
} as const

const noNul = Schema.makeFilter((value: string) => !value.includes('\0') || 'Must not contain a NUL character.')
const boundedText = (maxLength: number) =>
  Schema.String.check(Schema.isTrimmed(), Schema.isMinLength(1), Schema.isMaxLength(maxLength), noNul)
const uniqueBy = <A>(key: (item: A) => string, message: string) =>
  Schema.makeFilter((items: ReadonlyArray<A>) => new Set(items.map(key)).size === items.length || message)

export const harnessDisplayNameSchema = boundedText(HARNESS_SETTINGS_LIMITS.displayName)
export const harnessAccentColorSchema = Schema.String.check(
  Schema.makeFilter((value: string) => /^#[0-9a-fA-F]{6}$/.test(value) || 'Must be a #rrggbb colour.'),
)
/** Absolute path or `~`-prefixed path; S1 expands `~` and validates the file at detection time. */
export const harnessBinaryPathSchema = boundedText(HARNESS_SETTINGS_LIMITS.binaryPath)
export const harnessLaunchArgsSchema = harnessArgumentsSchema
export const harnessEnvironmentNameSchema = Schema.String.check(
  Schema.isMaxLength(HARNESS_SETTINGS_LIMITS.environmentName),
  Schema.makeFilter((value: string) => /^[A-Za-z_][A-Za-z0-9_]*$/.test(value) || 'Invalid environment variable name.'),
)
export const harnessEnvironmentValueSchema = Schema.String.check(
  Schema.isMaxLength(HARNESS_SETTINGS_LIMITS.environmentValue),
  noNul,
)
export const harnessModelSlugSchema = boundedText(HARNESS_SETTINGS_LIMITS.modelSlug)
export const harnessCustomModelSchema = Schema.Struct({
  slug: harnessModelSlugSchema,
  name: Schema.optionalKey(boundedText(HARNESS_SETTINGS_LIMITS.modelName)),
})
export type HarnessCustomModel = typeof harnessCustomModelSchema.Type

const customModelListSchema = Schema.Array(harnessCustomModelSchema).check(
  Schema.isMaxLength(HARNESS_SETTINGS_LIMITS.customModels),
  uniqueBy((model: HarnessCustomModel) => model.slug, 'Custom model slugs must be unique.'),
)
const modelSlugListSchema = Schema.Array(harnessModelSlugSchema).check(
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

const kindFields = <S extends Schema.Top & { readonly Type: { readonly name: string } }>(variable: S) => ({
  enabled: Schema.optionalKey(Schema.Boolean),
  displayName: Schema.optionalKey(harnessDisplayNameSchema),
  accentColor: Schema.optionalKey(harnessAccentColorSchema),
  binaryPath: Schema.optionalKey(harnessBinaryPathSchema),
  launchArgs: Schema.optionalKey(harnessLaunchArgsSchema),
  environment: Schema.optionalKey(environmentList(variable)),
  customModels: Schema.optionalKey(customModelListSchema),
  hiddenModels: Schema.optionalKey(modelSlugListSchema),
  favoriteModels: Schema.optionalKey(modelSlugListSchema),
  modelOrder: Schema.optionalKey(modelSlugListSchema),
})

/** Main-only per-kind settings. An absent field means the Harness default (enabled, spec name, PATH lookup). */
export const storedHarnessKindSettingsSchema = Schema.Struct(kindFields(storedHarnessEnvironmentVariableSchema))
export type StoredHarnessKindSettings = typeof storedHarnessKindSettingsSchema.Type
/** Renderer-safe per-kind settings. */
export const harnessKindSettingsViewSchema = Schema.Struct(kindFields(harnessEnvironmentVariableViewSchema))
export type HarnessKindSettingsView = typeof harnessKindSettingsViewSchema.Type

export const storedHarnessSettingsSchema = Schema.Struct({
  automaticUpdateChecks: Schema.Boolean,
  harnesses: Schema.Record(harnessKindSchema, Schema.optionalKey(storedHarnessKindSettingsSchema)),
})
export type StoredHarnessSettings = typeof storedHarnessSettingsSchema.Type

export const harnessSettingsViewSchema = Schema.Struct({
  automaticUpdateChecks: Schema.Boolean,
  /** False when safeStorage cannot encrypt; the UI must not offer sensitive variables then. */
  encryptionAvailable: Schema.Boolean,
  harnesses: Schema.Record(harnessKindSchema, Schema.optionalKey(harnessKindSettingsViewSchema)),
})
export type HarnessSettingsView = typeof harnessSettingsViewSchema.Type

export const DEFAULT_HARNESS_SETTINGS: StoredHarnessSettings = { automaticUpdateChecks: true, harnesses: {} }

const kindPatch = <const Tag extends string, F extends Schema.Struct.Fields>(tag: Tag, fields: F) =>
  Schema.Struct({ _tag: Schema.Literal(tag), kind: harnessKindSchema, ...fields })

/** Renderer mutations. `null` clears a field back to the Harness default; an empty list clears a list. */
export const harnessSettingsPatchSchema = Schema.Union([
  kindPatch('set-enabled', { enabled: Schema.Boolean }),
  kindPatch('set-runtime', {
    binaryPath: Schema.NullOr(harnessBinaryPathSchema),
    launchArgs: Schema.NullOr(harnessLaunchArgsSchema),
  }),
  kindPatch('set-identity', {
    displayName: Schema.NullOr(harnessDisplayNameSchema),
    accentColor: Schema.NullOr(harnessAccentColorSchema),
  }),
  /** Replaces the whole list. A sensitive entry sent back as `{ redacted: true }` keeps its stored ciphertext. */
  kindPatch('set-environment', { environment: environmentList(harnessEnvironmentVariableInputSchema) }),
  kindPatch('set-custom-models', { customModels: customModelListSchema }),
  kindPatch('set-model-preferences', {
    hidden: modelSlugListSchema,
    favorites: modelSlugListSchema,
    order: modelSlugListSchema,
  }),
  kindPatch('reset', {}),
  Schema.Struct({ _tag: Schema.Literal('set-automatic-update-checks'), enabled: Schema.Boolean }),
])
export type HarnessSettingsPatch = typeof harnessSettingsPatchSchema.Type

// ── Forward-compatible file decoding ─────────────────────────────────────────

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

/** Per-kind file entry: each invalid field, list entry or duplicate is dropped on its own. */
export const lenientHarnessKindSettingsSchema = Schema.Struct({
  enabled: lenient(Schema.Boolean),
  displayName: lenient(harnessDisplayNameSchema),
  accentColor: lenient(harnessAccentColorSchema),
  binaryPath: lenient(harnessBinaryPathSchema),
  // Arguments are positional: an invalid list is dropped whole rather than re-ordered.
  launchArgs: lenient(harnessLaunchArgsSchema),
  environment: lenient(
    lenientArray(
      storedHarnessEnvironmentVariableSchema,
      HARNESS_SETTINGS_LIMITS.environmentVariables,
      (entry: StoredHarnessEnvironmentVariable) => entry.name,
    ),
  ),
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

/** The persisted file. Unknown top-level keys are ignored; unknown Harness kinds are kept raw by the store. */
export const harnessSettingsFileSchema = Schema.Struct({
  version: lenient(Schema.Number),
  automaticUpdateChecks: Schema.Boolean.pipe(
    Schema.withDecodingDefault(Effect.succeed(true)),
    Schema.catchDecoding(() => Effect.succeedSome(true)),
  ),
  harnesses: Schema.Record(Schema.String, Schema.Unknown).pipe(
    Schema.withDecodingDefault(Effect.succeed({})),
    Schema.catchDecoding(() => Effect.succeedSome({})),
  ),
})

export const HARNESS_SETTINGS_FILE_VERSION = 1

export interface DecodedHarnessSettingsFile {
  readonly settings: StoredHarnessSettings
  /** Entries for kinds this build does not know, preserved verbatim on the next write. */
  readonly unknownHarnesses: Readonly<Record<string, unknown>>
}

const isHarnessKind = Schema.is(harnessKindSchema)

/** Never fails: a malformed document decodes to defaults, a malformed entry to its valid remainder. */
export function decodeHarnessSettingsFile(input: unknown): DecodedHarnessSettingsFile {
  const file = Schema.decodeUnknownOption(harnessSettingsFileSchema)(input)
  if (file._tag === 'None') return { settings: DEFAULT_HARNESS_SETTINGS, unknownHarnesses: {} }
  const harnesses: Partial<Record<HarnessKind, StoredHarnessKindSettings>> = {}
  const unknownHarnesses: Record<string, unknown> = {}
  for (const [kind, entry] of Object.entries(file.value.harnesses)) {
    if (!isHarnessKind(kind)) {
      unknownHarnesses[kind] = entry
      continue
    }
    const decoded = Schema.decodeUnknownOption(lenientHarnessKindSettingsSchema)(entry)
    if (decoded._tag === 'Some' && Object.keys(decoded.value).length > 0) harnesses[kind] = decoded.value
  }
  return { settings: { automaticUpdateChecks: file.value.automaticUpdateChecks, harnesses }, unknownHarnesses }
}

/** Replaces every sensitive value with the redaction marker. */
export function toHarnessSettingsView(
  settings: StoredHarnessSettings,
  encryptionAvailable: boolean,
): HarnessSettingsView {
  const harnesses: Partial<Record<HarnessKind, HarnessKindSettingsView>> = {}
  for (const kind of HARNESS_KINDS) {
    const entry = settings.harnesses[kind]
    if (!entry) continue
    const { environment, ...rest } = entry
    harnesses[kind] = environment
      ? {
          ...rest,
          environment: environment.map(variable =>
            variable.sensitive ? { name: variable.name, sensitive: true, value: HARNESS_REDACTED_VALUE } : variable,
          ),
        }
      : rest
  }
  return { automaticUpdateChecks: settings.automaticUpdateChecks, encryptionAvailable, harnesses }
}
