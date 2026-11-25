import * as Effect from 'effect/Effect'
import * as Schema from 'effect/Schema'

import type { HarnessSettingsStoreService } from '@/core/ports/harness-settings.js'
import { harnessKindSchema, type StoredHarnessSettings } from '@/shared/schemas/harness-settings.js'

import type { HarnessInfo } from './detect.js'
import { resolveInstalledClaudeExecutable } from './drivers/claude/executable.js'
import { discoverNativeHarnessExecutables } from './native-executables.js'
import {
  claudeExtraArgs,
  harnessKindRuntimeKey,
  harnessKindSettings,
  IGNORED_LAUNCH_ARGS,
  INVALID_BINARY_PATH,
  shimLaunchArgs,
  STALE_HARNESS_RUNTIME,
  UNAVAILABLE_ENVIRONMENT,
} from './runtime-settings.js'

const isHarnessKind = Schema.is(harnessKindSchema)

export const prepareHarnessInventory = Effect.fn('prepareHarnessInventory')(function* (
  inventory: readonly HarnessInfo[],
  store: HarnessSettingsStoreService,
  detectedSettings: StoredHarnessSettings['instances'],
  pathEnv: string,
) {
  return yield* Effect.forEach(inventory, info =>
    Effect.gen(function* () {
      const kind = info.kind
      if (info.unavailable || !isHarnessKind(kind)) return info
      const detectedKey = harnessKindRuntimeKey(harnessKindSettings(detectedSettings, kind))
      const isRuntimeCurrent = store.get.pipe(
        Effect.map(settings => harnessKindRuntimeKey(harnessKindSettings(settings.instances, kind)) === detectedKey),
      )
      const resolveEnvironment = store.resolvedEnvironment(kind)
      const customModelIds = store.get.pipe(
        Effect.map(settings => settings.instances[kind]?.config?.customModels?.map(model => model.slug) ?? []),
      )
      const environment = yield* Effect.result(resolveEnvironment)
      if (!(yield* isRuntimeCurrent)) {
        return { ...info, unavailable: { status: 'error' as const, message: STALE_HARNESS_RUNTIME } }
      }
      if (environment._tag === 'Failure') {
        return { ...info, unavailable: { status: 'error' as const, message: UNAVAILABLE_ENVIRONMENT } }
      }
      if (
        kind === 'claude' &&
        info.binaryOverride &&
        !resolveInstalledClaudeExecutable(process.platform, () => null, undefined, undefined, info.binaryOverride)
      ) {
        return { ...info, unavailable: { status: 'error' as const, message: INVALID_BINARY_PATH } }
      }
      const [nativeExecutable] =
        kind === 'codex'
          ? yield* discoverNativeHarnessExecutables({
              pathEnv,
              ...(info.binaryOverride ? { binaryOverride: info.binaryOverride } : {}),
              environment: environment.success,
            })
          : []
      if (kind === 'codex' && !nativeExecutable && (info.binaryOverride || info.nativeOnly)) {
        return {
          ...info,
          unavailable: { status: 'error' as const, message: 'The executable could not be validated as Codex.' },
        }
      }
      const launchArgs = info.launchArgs ?? []
      const ignoredArgs =
        kind === 'claude'
          ? claudeExtraArgs(launchArgs) === undefined
          : shimLaunchArgs(
              nativeExecutable?.validatedExecutable ?? (info.bundledEntry ? process.execPath : info.bin),
              launchArgs,
            ).length !== launchArgs.length
      return {
        ...info,
        resolveEnvironment,
        isRuntimeCurrent,
        customModelIds,
        ...(nativeExecutable ? { nativeExecutable, bin: nativeExecutable.validatedExecutable } : {}),
        ...(ignoredArgs ? { launchWarning: IGNORED_LAUNCH_ARGS } : {}),
      }
    }),
  )
})
