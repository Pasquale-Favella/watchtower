import * as Schema from 'effect/Schema'

import { FORGE_KINDS, forgeDefinition, forgeHostSchema, type ForgeKind, forgeKindSchema } from './forges.js'
import { harnessEncryptedValueSchema } from './harness-driver-config.js'

/**
 * Source control settings (ADR 0050): per forge, the hosts the user configured and the credentials Watchtower uses for
 * them. Owned by main and persisted in `<userData>/source-control-settings.json`. A token travels in plaintext only on
 * the `sourceControl:updateSettings` request; main encrypts it with Electron safeStorage and every view reports only
 * whether one is saved.
 */
export const SOURCE_CONTROL_SETTINGS_FILE_VERSION = 1
export const SOURCE_CONTROL_SETTINGS_LIMITS = { hosts: 32, account: 256, email: 320, token: 4096 } as const

const noNul = Schema.makeFilter((value: string) => !value.includes('\0') || 'Must not contain a NUL character.')
export const forgeAccountSchema = Schema.String.check(
  Schema.isMinLength(1),
  Schema.isMaxLength(SOURCE_CONTROL_SETTINGS_LIMITS.account),
  Schema.isPattern(/^[^\s]+$/),
)
export const forgeEmailSchema = Schema.String.check(
  Schema.isMaxLength(SOURCE_CONTROL_SETTINGS_LIMITS.email),
  Schema.isPattern(/^[^\s@]+@[^\s@]+$/),
)
export const forgeTokenSchema = Schema.String.check(
  Schema.isMinLength(1),
  Schema.isMaxLength(SOURCE_CONTROL_SETTINGS_LIMITS.token),
  Schema.isPattern(/^\S+$/),
  noNul,
)

export const storedForgeHostSchema = Schema.Struct({
  enabled: Schema.Boolean,
  /** The CLI account used on this host when no token is saved. */
  account: Schema.optionalKey(forgeAccountSchema),
})
export type StoredForgeHost = typeof storedForgeHostSchema.Type

export const storedForgeSettingsSchema = Schema.Struct({
  hosts: Schema.optionalKey(Schema.Record(forgeHostSchema, storedForgeHostSchema)),
  tokens: Schema.optionalKey(Schema.Record(forgeHostSchema, harnessEncryptedValueSchema)),
  email: Schema.optionalKey(forgeEmailSchema),
})
export type StoredForgeSettings = typeof storedForgeSettingsSchema.Type

export interface StoredSourceControlSettings {
  readonly forges: Readonly<Partial<Record<ForgeKind, StoredForgeSettings>>>
}

export const forgeHostViewSchema = Schema.Struct({
  host: forgeHostSchema,
  enabled: Schema.Boolean,
  account: Schema.NullOr(forgeAccountSchema),
  hasToken: Schema.Boolean,
  /** The forge's public host: always listed, never removable. */
  builtIn: Schema.Boolean,
})
export type ForgeHostView = typeof forgeHostViewSchema.Type

export const forgeSettingsViewSchema = Schema.Struct({
  kind: forgeKindSchema,
  hosts: Schema.Array(forgeHostViewSchema),
  email: Schema.NullOr(forgeEmailSchema),
})
export type ForgeSettingsView = typeof forgeSettingsViewSchema.Type

export const sourceControlSettingsViewSchema = Schema.Struct({
  /** False when the OS cannot encrypt; tokens cannot be saved then. */
  encryptionAvailable: Schema.Boolean,
  forges: Schema.Array(forgeSettingsViewSchema),
})
export type SourceControlSettingsView = typeof sourceControlSettingsViewSchema.Type

export const sourceControlSettingsMutationSchema = Schema.Union([
  Schema.TaggedStruct('set-host', {
    forge: forgeKindSchema,
    host: forgeHostSchema,
    enabled: Schema.Boolean,
    account: Schema.NullOr(forgeAccountSchema),
  }),
  Schema.TaggedStruct('remove-host', { forge: forgeKindSchema, host: forgeHostSchema }),
  /** `null` removes the saved token. */
  Schema.TaggedStruct('set-token', {
    forge: forgeKindSchema,
    host: forgeHostSchema,
    token: Schema.NullOr(forgeTokenSchema),
  }),
  Schema.TaggedStruct('set-email', { forge: forgeKindSchema, email: Schema.NullOr(forgeEmailSchema) }),
])
export type SourceControlSettingsMutation = typeof sourceControlSettingsMutationSchema.Type

const decodeForge = Schema.decodeUnknownOption(storedForgeSettingsSchema)
const decodeHost = Schema.decodeUnknownOption(storedForgeHostSchema)
const decodeToken = Schema.decodeUnknownOption(harnessEncryptedValueSchema)
const isHost = Schema.is(forgeHostSchema)
const isKind = Schema.is(forgeKindSchema)
const isEmail = Schema.is(forgeEmailSchema)

const record = (value: unknown): Readonly<Record<string, unknown>> =>
  value !== null && typeof value === 'object' && !Array.isArray(value) ? (value as Record<string, unknown>) : {}

/** Drops an invalid host, token or field on its own, so one bad entry never loses the rest. */
function decodeForgeEntry(raw: unknown): StoredForgeSettings {
  const whole = decodeForge(raw)
  if (whole._tag === 'Some') return whole.value
  const value = record(raw)
  const hosts = Object.fromEntries(
    Object.entries(record(value.hosts)).flatMap(([host, entry]) => {
      const decoded = decodeHost(entry)
      return isHost(host) && decoded._tag === 'Some' ? [[host, decoded.value]] : []
    }),
  )
  const tokens = Object.fromEntries(
    Object.entries(record(value.tokens)).flatMap(([host, entry]) => {
      const decoded = decodeToken(entry)
      return isHost(host) && decoded._tag === 'Some' ? [[host, decoded.value]] : []
    }),
  )
  return {
    ...(Object.keys(hosts).length > 0 ? { hosts } : {}),
    ...(Object.keys(tokens).length > 0 ? { tokens } : {}),
    ...(isEmail(value.email) ? { email: value.email } : {}),
  }
}

/** Forward compatible: forges this build does not know are returned separately and written back verbatim. */
export function decodeSourceControlSettingsFile(raw: unknown): {
  readonly settings: StoredSourceControlSettings
  readonly unknownForges: Readonly<Record<string, unknown>>
} {
  const forges: Partial<Record<ForgeKind, StoredForgeSettings>> = {}
  const unknownForges: Record<string, unknown> = {}
  for (const [kind, entry] of Object.entries(record(record(raw).forges))) {
    if (isKind(kind)) forges[kind] = decodeForgeEntry(entry)
    else unknownForges[kind] = entry
  }
  return { settings: { forges }, unknownForges }
}

export function toSourceControlSettingsView(
  settings: StoredSourceControlSettings,
  encryptionAvailable: boolean,
): SourceControlSettingsView {
  return {
    encryptionAvailable,
    forges: FORGE_KINDS.map(kind => {
      const stored = settings.forges[kind] ?? {}
      const publicHost = forgeDefinition(kind).publicHost
      const names = new Set<string>([
        ...(publicHost ? [publicHost] : []),
        ...Object.keys(stored.hosts ?? {}),
        ...Object.keys(stored.tokens ?? {}),
      ])
      return {
        kind,
        email: stored.email ?? null,
        hosts: [...names].map(host => {
          const entry = stored.hosts?.[host]
          return {
            host,
            enabled: entry?.enabled ?? true,
            account: entry?.account ?? null,
            hasToken: stored.tokens?.[host] !== undefined,
            builtIn: host === publicHost,
          }
        }),
      }
    }),
  }
}

/** Every host the user added, mapped to its forge, so routing reaches self-hosted instances. */
export function configuredForgeHosts(settings: StoredSourceControlSettings): Readonly<Record<string, ForgeKind>> {
  const hosts: Record<string, ForgeKind> = {}
  for (const kind of FORGE_KINDS) {
    const stored = settings.forges[kind]
    for (const host of [...Object.keys(stored?.hosts ?? {}), ...Object.keys(stored?.tokens ?? {})]) hosts[host] = kind
  }
  return hosts
}
