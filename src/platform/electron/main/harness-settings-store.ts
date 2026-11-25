import { mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs'
import { dirname } from 'node:path'

import * as Effect from 'effect/Effect'
import * as Layer from 'effect/Layer'
import * as PubSub from 'effect/PubSub'
import * as Ref from 'effect/Ref'
import * as Schema from 'effect/Schema'
import * as Semaphore from 'effect/Semaphore'
import * as Stream from 'effect/Stream'

import { HarnessSettingsError, HarnessSettingsStore } from '@/core/ports/harness-settings.js'
import { SecretCipher } from '@/core/ports/secret-cipher.js'
import {
  decodeHarnessSettingsFile,
  HARNESS_SETTINGS_FILE_VERSION,
  type HarnessKind,
  type HarnessSettingsPatch,
  type HarnessSettingsView,
  type StoredHarnessEnvironmentVariable,
  type StoredHarnessKindSettings,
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

function withFields(
  entry: StoredHarnessKindSettings,
  fields: Partial<{ [K in keyof StoredHarnessKindSettings]: StoredHarnessKindSettings[K] | null }>,
): StoredHarnessKindSettings {
  const cleared = (value: unknown) =>
    value === null || value === undefined || (Array.isArray(value) && value.length === 0)
  const merged: Record<string, unknown> = { ...entry, ...fields }
  return Object.fromEntries(Object.entries(merged).filter(([, value]) => !cleared(value))) as StoredHarnessKindSettings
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

  const currentView = Effect.gen(function* () {
    return toHarnessSettingsView(yield* Ref.get(state), yield* cipher.isAvailable)
  })

  const encryptEnvironment = Effect.fnUntraced(function* (
    previous: ReadonlyArray<StoredHarnessEnvironmentVariable> | undefined,
    input: Extract<HarnessSettingsPatch, { _tag: 'set-environment' }>['environment'],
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
      if (!(yield* cipher.isAvailable)) return yield* new HarnessSettingsError({ code: 'encryption-unavailable' })
      const encrypted = yield* cipher.encrypt(variable.value).pipe(
        Effect.mapError(
          error =>
            new HarnessSettingsError({
              code: error.code === 'unavailable' ? 'encryption-unavailable' : 'encryption-failed',
            }),
        ),
      )
      stored.push({ name: variable.name, sensitive: true, value: { encrypted } })
    }
    return stored
  })

  const nextSettings = Effect.fnUntraced(function* (current: StoredHarnessSettings, patch: HarnessSettingsPatch) {
    if (patch._tag === 'set-automatic-update-checks') return { ...current, automaticUpdateChecks: patch.enabled }
    const entry = current.harnesses[patch.kind] ?? {}
    let next: StoredHarnessKindSettings | undefined
    switch (patch._tag) {
      case 'set-enabled':
        // Enabled is the default, so only a disabled Harness is stored.
        next = withFields(entry, { enabled: patch.enabled ? null : false })
        break
      case 'set-runtime':
        next = withFields(entry, { binaryPath: patch.binaryPath, launchArgs: patch.launchArgs })
        break
      case 'set-identity':
        next = withFields(entry, { displayName: patch.displayName, accentColor: patch.accentColor })
        break
      case 'set-environment':
        next = withFields(entry, { environment: yield* encryptEnvironment(entry.environment, patch.environment) })
        break
      case 'set-custom-models':
        next = withFields(entry, { customModels: patch.customModels })
        break
      case 'set-model-preferences':
        next = withFields(entry, {
          hiddenModels: patch.hidden,
          favoriteModels: patch.favorites,
          modelOrder: patch.order,
        })
        break
      case 'reset':
        next = undefined
        break
    }
    const others = Object.fromEntries(
      Object.entries(current.harnesses).filter(([kind]) => kind !== patch.kind),
    ) as StoredHarnessSettings['harnesses']
    const harnesses = next === undefined || Object.keys(next).length === 0 ? others : { ...others, [patch.kind]: next }
    return { ...current, harnesses }
  })

  const apply = Effect.fn('HarnessSettingsStore.apply')(function* (patch: HarnessSettingsPatch) {
    const view = yield* gate.withPermit(
      Effect.gen(function* () {
        const candidate = yield* nextSettings(yield* Ref.get(state), patch)
        const validated = yield* Schema.decodeUnknownEffect(storedHarnessSettingsSchema)(candidate).pipe(
          Effect.mapError(() => new HarnessSettingsError({ code: 'invalid-settings' })),
        )
        const document = {
          version: HARNESS_SETTINGS_FILE_VERSION,
          automaticUpdateChecks: validated.automaticUpdateChecks,
          harnesses: { ...decoded.unknownHarnesses, ...validated.harnesses },
        }
        yield* options.persistence.write(`${JSON.stringify(document, null, 2)}\n`)
        yield* Ref.set(state, validated)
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

  const resolvedEnvironment = Effect.fn('HarnessSettingsStore.resolvedEnvironment')(function* (kind: HarnessKind) {
    const environment = (yield* Ref.get(state)).harnesses[kind]?.environment ?? []
    const resolved: Record<string, string> = {}
    for (const variable of environment) {
      resolved[variable.name] = variable.sensitive
        ? yield* cipher
            .decrypt(variable.value.encrypted)
            .pipe(Effect.mapError(() => new HarnessSettingsError({ code: 'decryption-failed' })))
        : variable.value
    }
    return resolved
  })

  return HarnessSettingsStore.of({
    get: Ref.get(state),
    view: currentView,
    apply,
    changes: Stream.fromPubSub(pubsub),
    resolvedEnvironment,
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
