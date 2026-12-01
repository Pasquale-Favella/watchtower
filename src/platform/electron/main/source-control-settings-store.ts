import { mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs'
import { dirname } from 'node:path'

import * as Effect from 'effect/Effect'
import * as Layer from 'effect/Layer'
import * as PubSub from 'effect/PubSub'
import * as Redacted from 'effect/Redacted'
import * as Ref from 'effect/Ref'
import * as Schema from 'effect/Schema'
import * as Semaphore from 'effect/Semaphore'
import * as Stream from 'effect/Stream'

import { SecretCipher } from '@/core/ports/secret-cipher.js'
import { SourceControlSettingsError, SourceControlSettingsStore } from '@/core/ports/source-control-settings.js'
import { forgeDefinition, type ForgeKind } from '@/shared/schemas/forges.js'
import {
  configuredForgeHosts,
  decodeSourceControlSettingsFile,
  SOURCE_CONTROL_SETTINGS_FILE_VERSION,
  SOURCE_CONTROL_SETTINGS_LIMITS,
  type SourceControlSettingsMutation,
  type SourceControlSettingsView,
  type StoredForgeSettings,
  storedForgeSettingsSchema,
  type StoredSourceControlSettings,
  toSourceControlSettingsView,
} from '@/shared/schemas/source-control-settings.js'

/** Raw document IO, so tests can run the store in memory. `read` yields undefined when no file exists. */
export interface SourceControlSettingsPersistence {
  readonly read: Effect.Effect<string | undefined, SourceControlSettingsError>
  readonly write: (json: string) => Effect.Effect<void, SourceControlSettingsError>
}

const errorCode = Schema.decodeUnknownOption(Schema.Struct({ code: Schema.String }))
const persistFailed = () => new SourceControlSettingsError({ code: 'persist-failed' })

/** `<userData>/source-control-settings.json`, written through a temporary file and a rename. */
export function sourceControlSettingsFilePersistence(file: string): SourceControlSettingsPersistence {
  return {
    read: Effect.try({ try: () => readFileSync(file, 'utf8'), catch: cause => cause }).pipe(
      Effect.catch(cause => {
        const code = errorCode(cause)
        return code._tag === 'Some' && code.value.code === 'ENOENT'
          ? Effect.succeed(undefined)
          : Effect.fail(persistFailed())
      }),
    ),
    write: json =>
      Effect.try({
        try: () => {
          const temporary = `${file}.${process.pid}.tmp`
          mkdirSync(dirname(file), { recursive: true })
          try {
            writeFileSync(temporary, json, { encoding: 'utf8', mode: 0o600 })
            renameSync(temporary, file)
          } catch (error) {
            rmSync(temporary, { force: true })
            throw error
          }
        },
        catch: persistFailed,
      }),
  }
}

export function sourceControlSettingsMemoryPersistence(initial?: string): SourceControlSettingsPersistence & {
  readonly contents: () => string | undefined
} {
  let contents = initial
  return {
    read: Effect.sync(() => contents),
    write: json =>
      Effect.sync(() => {
        contents = json
      }),
    contents: () => contents,
  }
}

export interface SourceControlSettingsStoreOptions {
  readonly persistence: SourceControlSettingsPersistence
  /** Called after each applied change, e.g. to publish a lifecycle event. */
  readonly onChange?: (view: SourceControlSettingsView) => void
}

const withoutKey = <V>(record: Readonly<Record<string, V>> | undefined, key: string) =>
  Object.fromEntries(Object.entries(record ?? {}).filter(([entry]) => entry !== key))

/** Drops empty collections so an untouched forge is not stored. */
function compact(entry: StoredForgeSettings): StoredForgeSettings {
  return {
    ...(entry.hosts && Object.keys(entry.hosts).length > 0 ? { hosts: entry.hosts } : {}),
    ...(entry.tokens && Object.keys(entry.tokens).length > 0 ? { tokens: entry.tokens } : {}),
    ...(entry.email ? { email: entry.email } : {}),
  }
}

const makeSourceControlSettingsStore = Effect.fnUntraced(function* (options: SourceControlSettingsStoreOptions) {
  const cipher = yield* SecretCipher
  const raw = yield* options.persistence.read.pipe(
    Effect.tapError(() =>
      Effect.logWarning('source-control-settings.load').pipe(Effect.annotateLogs({ code: 'persist-failed' })),
    ),
    Effect.orElseSucceed(() => undefined),
  )
  const parsed =
    raw === undefined
      ? {}
      : yield* Effect.try({ try: () => JSON.parse(raw) as unknown, catch: () => undefined }).pipe(
          Effect.tapError(() =>
            Effect.logWarning('source-control-settings.load').pipe(Effect.annotateLogs({ code: 'invalid-json' })),
          ),
          Effect.orElseSucceed(() => ({})),
        )
  const decoded = decodeSourceControlSettingsFile(parsed)
  const state = yield* Ref.make<StoredSourceControlSettings>(decoded.settings)
  const gate = yield* Semaphore.make(1)
  const pubsub = yield* Effect.acquireRelease(PubSub.unbounded<SourceControlSettingsView>(), PubSub.shutdown)

  const currentView = Effect.gen(function* () {
    return toSourceControlSettingsView(yield* Ref.get(state), yield* cipher.isAvailable)
  })

  const encrypt = Effect.fnUntraced(function* (value: string) {
    if (!(yield* cipher.isAvailable)) return yield* new SourceControlSettingsError({ code: 'encryption-unavailable' })
    const encrypted = yield* cipher.encrypt(value).pipe(
      Effect.mapError(
        error =>
          new SourceControlSettingsError({
            code: error.code === 'unavailable' ? 'encryption-unavailable' : 'encryption-failed',
          }),
      ),
    )
    return { encrypted }
  })

  const nextForge = Effect.fnUntraced(function* (
    current: StoredForgeSettings,
    mutation: SourceControlSettingsMutation,
  ) {
    const definition = forgeDefinition(mutation.forge)
    switch (mutation._tag) {
      case 'set-host': {
        if (mutation.host !== definition.publicHost && !definition.selfHosted)
          return yield* new SourceControlSettingsError({ code: 'invalid-settings' })
        const hosts = { ...current.hosts }
        if (!(mutation.host in hosts) && Object.keys(hosts).length >= SOURCE_CONTROL_SETTINGS_LIMITS.hosts)
          return yield* new SourceControlSettingsError({ code: 'invalid-settings' })
        hosts[mutation.host] = { enabled: mutation.enabled, ...(mutation.account ? { account: mutation.account } : {}) }
        // The public host keeps no entry while it is on with the CLI's active account.
        return mutation.host === definition.publicHost && mutation.enabled && !mutation.account
          ? { ...current, hosts: withoutKey(hosts, mutation.host) }
          : { ...current, hosts }
      }
      case 'remove-host':
        if (mutation.host === definition.publicHost)
          return yield* new SourceControlSettingsError({ code: 'built-in-host' })
        if (!current.hosts?.[mutation.host] && !current.tokens?.[mutation.host])
          return yield* new SourceControlSettingsError({ code: 'unknown-host' })
        return {
          ...current,
          hosts: withoutKey(current.hosts, mutation.host),
          tokens: withoutKey(current.tokens, mutation.host),
        }
      case 'set-token': {
        if (mutation.host !== definition.publicHost && !definition.selfHosted)
          return yield* new SourceControlSettingsError({ code: 'invalid-settings' })
        if (mutation.token === null) return { ...current, tokens: withoutKey(current.tokens, mutation.host) }
        const hosts = current.hosts ?? {}
        // A token for a new self-hosted host also registers that host.
        const registered =
          mutation.host in hosts || mutation.host === definition.publicHost
            ? hosts
            : { ...hosts, [mutation.host]: { enabled: true } }
        return {
          ...current,
          hosts: registered,
          tokens: { ...current.tokens, [mutation.host]: yield* encrypt(mutation.token) },
        }
      }
      case 'set-email':
        if (!definition.usesEmail) return yield* new SourceControlSettingsError({ code: 'invalid-settings' })
        return mutation.email === null
          ? {
              ...(current.hosts ? { hosts: current.hosts } : {}),
              ...(current.tokens ? { tokens: current.tokens } : {}),
            }
          : { ...current, email: mutation.email }
    }
  })

  const apply = Effect.fn('SourceControlSettingsStore.apply')(function* (mutation: SourceControlSettingsMutation) {
    const view = yield* gate.withPermit(
      Effect.gen(function* () {
        const current = yield* Ref.get(state)
        const forge = compact(yield* nextForge(current.forges[mutation.forge] ?? {}, mutation))
        const validated = yield* Schema.decodeUnknownEffect(storedForgeSettingsSchema)(forge).pipe(
          Effect.mapError(() => new SourceControlSettingsError({ code: 'invalid-settings' })),
        )
        const forges: Partial<Record<ForgeKind, StoredForgeSettings>> = { ...current.forges }
        if (Object.keys(validated).length > 0) forges[mutation.forge] = validated
        const kept = Object.keys(validated).length > 0 ? forges : withoutKey(forges, mutation.forge)
        const document = {
          version: SOURCE_CONTROL_SETTINGS_FILE_VERSION,
          forges: { ...decoded.unknownForges, ...kept },
        }
        yield* options.persistence.write(`${JSON.stringify(document, null, 2)}\n`)
        yield* Ref.set(state, { forges: kept })
        return yield* currentView
      }),
    )
    yield* PubSub.publish(pubsub, view)
    if (options.onChange) {
      const onChange = options.onChange
      yield* Effect.sync(() => onChange(view)).pipe(Effect.catchDefect(() => Effect.void))
    }
    return view
  })

  const credentials = Effect.fn('SourceControlSettingsStore.credentials')(function* (kind: ForgeKind, host: string) {
    const stored = (yield* Ref.get(state)).forges[kind]
    const entry = stored?.hosts?.[host]
    const encrypted = stored?.tokens?.[host]
    const token = encrypted
      ? yield* cipher
          .decrypt(encrypted.encrypted)
          .pipe(Effect.mapError(() => new SourceControlSettingsError({ code: 'decryption-failed' })))
      : null
    return {
      enabled: entry?.enabled ?? true,
      account: entry?.account ?? null,
      token: token ? Redacted.make(token) : null,
      email: stored?.email ?? null,
    }
  })

  return SourceControlSettingsStore.of({
    get: Ref.get(state),
    view: currentView,
    apply,
    changes: Stream.fromPubSub(pubsub),
    configuredHosts: Effect.map(Ref.get(state), configuredForgeHosts),
    credentials,
  })
})

export const sourceControlSettingsStoreLayer = (
  options: SourceControlSettingsStoreOptions,
): Layer.Layer<SourceControlSettingsStore, never, SecretCipher> =>
  Layer.effect(SourceControlSettingsStore, makeSourceControlSettingsStore(options))

/** In-memory store with no encryption, for tests and compositions that supply none. */
export const sourceControlSettingsMemoryLayer = (initial?: string): Layer.Layer<SourceControlSettingsStore> =>
  sourceControlSettingsStoreLayer({ persistence: sourceControlSettingsMemoryPersistence(initial) }).pipe(
    Layer.provide(SecretCipher.unavailable),
  )
