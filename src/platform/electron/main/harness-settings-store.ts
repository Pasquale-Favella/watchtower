import { mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs'
import { dirname } from 'node:path'

import * as Effect from 'effect/Effect'
import * as Layer from 'effect/Layer'
import * as PubSub from 'effect/PubSub'
import * as Ref from 'effect/Ref'
import * as Schema from 'effect/Schema'
import * as Semaphore from 'effect/Semaphore'
import * as Stream from 'effect/Stream'

import {
  type HarnessInstanceRemoval,
  HarnessSettingsError,
  HarnessSettingsStore,
} from '@/core/ports/harness-settings.js'
import { SecretCipher } from '@/core/ports/secret-cipher.js'
import {
  type HarnessConfigKey,
  type HarnessInstanceConfigInput,
  harnessSecretConfigKeys,
  pickHarnessDriverConfig,
  type StoredHarnessInstanceConfig,
} from '@/shared/schemas/harness-driver-config.js'
import { harnessDriverInfo, type HarnessInstanceId, isDefaultInstanceId } from '@/shared/schemas/harness-drivers.js'
import {
  decodeHarnessSettingsFile,
  findHarnessInstance,
  HARNESS_SETTINGS_FILE_VERSION,
  type HarnessEnvironmentVariableInput,
  type HarnessInstanceConfig,
  type HarnessSettingsMutation,
  type HarnessSettingsView,
  listHarnessInstances,
  type StoredHarnessEnvironmentVariable,
  type StoredHarnessInstance,
  type StoredHarnessSettings,
  storedHarnessSettingsSchema,
  toHarnessSettingsView,
} from '@/shared/schemas/harness-settings.js'

/** Raw document IO, so tests can run the store in memory. `read` yields undefined when no file exists. */
export interface HarnessSettingsPersistence {
  readonly read: Effect.Effect<string | undefined, HarnessSettingsError>
  readonly write: (json: string) => Effect.Effect<void, HarnessSettingsError>
}

const errorCode = Schema.decodeUnknownOption(Schema.Struct({ code: Schema.String }))

/** `<userData>/harness-settings.json`, written via a temp file and rename so a crash never leaves half a file. */
export function harnessSettingsFilePersistence(file: string): HarnessSettingsPersistence {
  return {
    read: Effect.try({
      try: () => readFileSync(file, 'utf8'),
      catch: cause => cause,
    }).pipe(
      Effect.catch(cause => {
        const code = errorCode(cause)
        return code._tag === 'Some' && code.value.code === 'ENOENT'
          ? Effect.succeed(undefined)
          : Effect.fail(new HarnessSettingsError({ code: 'persist-failed' }))
      }),
    ),
    write: json =>
      Effect.try({
        try: () => {
          const temporary = `${file}.${process.pid}.tmp`
          mkdirSync(dirname(file), { recursive: true })
          try {
            writeFileSync(temporary, json, 'utf8')
            renameSync(temporary, file)
          } catch (error) {
            rmSync(temporary, { force: true })
            throw error
          }
        },
        catch: () => new HarnessSettingsError({ code: 'persist-failed' }),
      }),
  }
}

export function harnessSettingsMemoryPersistence(initial?: string): HarnessSettingsPersistence & {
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

export interface HarnessSettingsStoreOptions {
  readonly persistence: HarnessSettingsPersistence
  /** Called after each applied change, e.g. to publish the lifecycle `HarnessSettingsChanged` event. */
  readonly onChange?: (view: HarnessSettingsView) => void
}

const cleared = (value: unknown) =>
  value === null || value === undefined || (Array.isArray(value) && value.length === 0)

/** Merges `fields` into `entry`; `null`, `undefined` and empty lists remove a key. */
function withFields<T extends object>(entry: T, fields: Partial<{ [K in keyof T]: T[K] | null }>): T {
  const merged: Record<string, unknown> = { ...entry, ...fields }
  return Object.fromEntries(Object.entries(merged).filter(([, value]) => !cleared(value))) as T
}

function withConfig(
  entry: StoredHarnessInstance,
  fields: Partial<{ [K in keyof StoredHarnessInstanceConfig]: StoredHarnessInstanceConfig[K] | null }>,
): StoredHarnessInstance {
  const config = withFields(entry.config ?? {}, fields)
  return withFields(entry, { config: Object.keys(config).length > 0 ? config : null })
}

const makeHarnessSettingsStore = Effect.fnUntraced(function* (options: HarnessSettingsStoreOptions) {
  const cipher = yield* SecretCipher
  const initial = yield* options.persistence.read.pipe(
    Effect.tapError(() =>
      Effect.logWarning('harness-settings.load').pipe(Effect.annotateLogs({ code: 'persist-failed' })),
    ),
    Effect.orElseSucceed(() => undefined),
  )
  const parsed =
    initial === undefined
      ? {}
      : yield* Effect.try({ try: () => JSON.parse(initial) as unknown, catch: () => undefined }).pipe(
          Effect.tapError(() =>
            Effect.logWarning('harness-settings.load').pipe(Effect.annotateLogs({ code: 'invalid-json' })),
          ),
          Effect.orElseSucceed(() => ({})),
        )
  const decoded = decodeHarnessSettingsFile(parsed)
  const state = yield* Ref.make<StoredHarnessSettings>(decoded.settings)
  const gate = yield* Semaphore.make(1)
  const pubsub = yield* Effect.acquireRelease(PubSub.unbounded<HarnessSettingsView>(), PubSub.shutdown)
  const removals = yield* Effect.acquireRelease(PubSub.unbounded<HarnessInstanceRemoval>(), PubSub.shutdown)
  /** Entries of drivers this build does not know, kept verbatim on every save until removed. */
  let unknownInstances: Readonly<Record<string, unknown>> = decoded.unknownInstances

  const currentView = Effect.gen(function* () {
    return toHarnessSettingsView(yield* Ref.get(state), yield* cipher.isAvailable)
  })

  const encryptSecret = Effect.fnUntraced(function* (value: string) {
    if (!(yield* cipher.isAvailable)) return yield* new HarnessSettingsError({ code: 'encryption-unavailable' })
    const encrypted = yield* cipher.encrypt(value).pipe(
      Effect.mapError(
        error =>
          new HarnessSettingsError({
            code: error.code === 'unavailable' ? 'encryption-unavailable' : 'encryption-failed',
          }),
      ),
    )
    return { encrypted }
  })

  const encryptEnvironment = Effect.fnUntraced(function* (
    previous: ReadonlyArray<StoredHarnessEnvironmentVariable> | undefined,
    input: ReadonlyArray<HarnessEnvironmentVariableInput>,
  ) {
    const stored: StoredHarnessEnvironmentVariable[] = []
    for (const variable of input) {
      if (!variable.sensitive) {
        stored.push(variable)
        continue
      }
      if (typeof variable.value !== 'string') {
        const kept = previous?.find(entry => entry.name === variable.name && entry.sensitive)
        if (!kept) return yield* new HarnessSettingsError({ code: 'missing-secret' })
        stored.push(kept)
        continue
      }
      stored.push({ name: variable.name, sensitive: true, value: yield* encryptSecret(variable.value) })
    }
    return stored
  })

  /** Keeps the driver's keys, encrypts new secrets and resolves redaction markers against `previous`. */
  const encryptConfig = Effect.fnUntraced(function* (
    driver: StoredHarnessInstance['driver'],
    previous: StoredHarnessInstanceConfig | undefined,
    input: HarnessInstanceConfigInput,
  ) {
    const secrets = new Set<HarnessConfigKey>(harnessSecretConfigKeys(driver))
    const stored: Record<string, unknown> = {}
    for (const [key, value] of Object.entries(pickHarnessDriverConfig(driver, input))) {
      if (cleared(value)) continue
      if (!secrets.has(key as HarnessConfigKey)) {
        stored[key] = value
        continue
      }
      if (typeof value === 'string') {
        stored[key] = yield* encryptSecret(value)
        continue
      }
      const kept = previous?.[key as HarnessConfigKey]
      if (kept === undefined) return yield* new HarnessSettingsError({ code: 'missing-secret' })
      stored[key] = kept
    }
    // Validated against the stored schema before anything is written.
    return stored as StoredHarnessInstanceConfig
  })

  const storeInstance = Effect.fnUntraced(function* (
    instanceId: HarnessInstanceId,
    previous: StoredHarnessInstance | undefined,
    input: HarnessInstanceConfig,
  ) {
    // A default instance always runs its own driver.
    if (isDefaultInstanceId(instanceId) && input.driver !== instanceId)
      return yield* new HarnessSettingsError({ code: 'invalid-settings' })
    // Secrets of another driver are never carried over.
    const kept = previous?.driver === input.driver ? previous : undefined
    const { environment, config, ...rest } = input
    let next: StoredHarnessInstance = rest
    if (environment) next = withFields(next, { environment: yield* encryptEnvironment(kept?.environment, environment) })
    if (config) {
      const stored = yield* encryptConfig(input.driver, kept?.config, config)
      if (Object.keys(stored).length > 0) next = { ...next, config: stored }
    }
    return next
  })

  const nextSettings = Effect.fnUntraced(function* (current: StoredHarnessSettings, mutation: HarnessSettingsMutation) {
    if (mutation._tag === 'set-automatic-update-checks') return { ...current, automaticUpdateChecks: mutation.enabled }
    const { instanceId } = mutation
    const stored = Object.hasOwn(current.instances, instanceId) ? current.instances[instanceId] : undefined
    const others = Object.fromEntries(Object.entries(current.instances).filter(([id]) => id !== instanceId))
    if (mutation._tag === 'remove') {
      if (!stored && !isDefaultInstanceId(instanceId) && !Object.hasOwn(unknownInstances, instanceId))
        return yield* new HarnessSettingsError({ code: 'unknown-instance' })
      return { ...current, instances: others }
    }
    let next: StoredHarnessInstance
    if (mutation._tag === 'create' || mutation._tag === 'upsert') {
      if (
        mutation._tag === 'create' &&
        (stored || isDefaultInstanceId(instanceId) || Object.hasOwn(unknownInstances, instanceId))
      )
        return yield* new HarnessSettingsError({ code: 'duplicate-instance' })
      next = yield* storeInstance(instanceId, stored, mutation.instance)
    } else {
      const entry = findHarnessInstance(current.instances, instanceId)
      if (!entry) return yield* new HarnessSettingsError({ code: 'unknown-instance' })
      switch (mutation._tag) {
        case 'set-enabled':
          // Only a state that differs from the driver default is stored.
          next = withFields(entry, {
            enabled: mutation.enabled === harnessDriverInfo(entry.driver).defaultEnabled ? null : mutation.enabled,
          })
          break
        case 'set-runtime':
          next = withConfig(entry, { binaryPath: mutation.binaryPath, launchArgs: mutation.launchArgs })
          break
        case 'set-identity':
          next = withFields(entry, { displayName: mutation.displayName, accentColor: mutation.accentColor })
          break
        case 'set-environment':
          next = withFields(entry, { environment: yield* encryptEnvironment(entry.environment, mutation.environment) })
          break
        case 'set-custom-models':
          next = withConfig(entry, { customModels: mutation.customModels })
          break
        case 'set-model-preferences':
          next = withConfig(entry, {
            hiddenModels: mutation.hidden,
            favoriteModels: mutation.favorites,
            modelOrder: mutation.order,
          })
          break
      }
    }
    // An untouched default instance is synthesized, so it is not stored.
    const empty = isDefaultInstanceId(instanceId) && Object.keys(next).every(key => key === 'driver')
    return { ...current, instances: empty ? others : { ...others, [instanceId]: next } }
  })

  const apply = Effect.fn('HarnessSettingsStore.apply')(function* (mutation: HarnessSettingsMutation) {
    const { view, removal } = yield* gate.withPermit(
      Effect.gen(function* () {
        const current = yield* Ref.get(state)
        const candidate = yield* nextSettings(current, mutation)
        const validated = yield* Schema.decodeUnknownEffect(storedHarnessSettingsSchema)(candidate).pipe(
          Effect.mapError(() => new HarnessSettingsError({ code: 'invalid-settings' })),
        )
        const removal: HarnessInstanceRemoval | undefined =
          mutation._tag === 'remove'
            ? { instanceId: mutation.instanceId, instance: findHarnessInstance(current.instances, mutation.instanceId) }
            : undefined
        const unknown = removal
          ? Object.fromEntries(Object.entries(unknownInstances).filter(([id]) => id !== removal.instanceId))
          : unknownInstances
        const document = {
          version: HARNESS_SETTINGS_FILE_VERSION,
          automaticUpdateChecks: validated.automaticUpdateChecks,
          instances: { ...unknown, ...validated.instances },
        }
        yield* options.persistence.write(`${JSON.stringify(document, null, 2)}\n`)
        yield* Ref.set(state, validated)
        unknownInstances = unknown
        return { view: yield* currentView, removal }
      }),
    )
    yield* PubSub.publish(pubsub, view)
    if (removal) yield* PubSub.publish(removals, removal)
    if (options.onChange) {
      const onChange = options.onChange
      yield* Effect.sync(() => onChange(view)).pipe(Effect.catchDefect(() => Effect.void))
    }
    return view
  })

  const decrypt = (encrypted: string) =>
    cipher.decrypt(encrypted).pipe(Effect.mapError(() => new HarnessSettingsError({ code: 'decryption-failed' })))

  const storedInstance = (instanceId: HarnessInstanceId) =>
    Effect.map(Ref.get(state), settings =>
      Object.hasOwn(settings.instances, instanceId) ? settings.instances[instanceId] : undefined,
    )

  const resolvedEnvironment = Effect.fn('HarnessSettingsStore.resolvedEnvironment')(function* (
    instanceId: HarnessInstanceId,
  ) {
    const environment = (yield* storedInstance(instanceId))?.environment ?? []
    const resolved: Record<string, string> = {}
    for (const variable of environment)
      resolved[variable.name] = variable.sensitive ? yield* decrypt(variable.value.encrypted) : variable.value
    return resolved
  })

  const resolvedSecretConfig = Effect.fn('HarnessSettingsStore.resolvedSecretConfig')(function* (
    instanceId: HarnessInstanceId,
  ) {
    const instance = yield* storedInstance(instanceId)
    const resolved: Record<string, string> = {}
    if (!instance?.config) return resolved
    for (const key of harnessSecretConfigKeys(instance.driver)) {
      const value = instance.config[key]
      if (value && typeof value === 'object' && 'encrypted' in value) resolved[key] = yield* decrypt(value.encrypted)
    }
    return resolved
  })

  return HarnessSettingsStore.of({
    get: Ref.get(state),
    instances: Effect.map(Ref.get(state), settings => listHarnessInstances(settings.instances)),
    view: currentView,
    apply,
    changes: Stream.fromPubSub(pubsub),
    removals: Stream.fromPubSub(removals),
    resolvedEnvironment,
    resolvedSecretConfig,
  })
})

export const harnessSettingsStoreLayer = (
  options: HarnessSettingsStoreOptions,
): Layer.Layer<HarnessSettingsStore, never, SecretCipher> =>
  Layer.effect(HarnessSettingsStore, makeHarnessSettingsStore(options))

/** In-memory store with no encryption; the default when the composition supplies none. */
export const harnessSettingsMemoryLayer = (initial?: string): Layer.Layer<HarnessSettingsStore> =>
  harnessSettingsStoreLayer({ persistence: harnessSettingsMemoryPersistence(initial) }).pipe(
    Layer.provide(SecretCipher.unavailable),
  )
