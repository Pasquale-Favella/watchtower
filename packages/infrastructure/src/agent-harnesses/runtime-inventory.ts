import { isAbsolute } from 'node:path'

import type { HarnessLaunchers } from '@watchtower/core/ports/harness-launchers'
import type { HarnessSettingsStoreService } from '@watchtower/core/ports/harness-settings'
import { acpHarnessConnectionSchema } from '@watchtower/shared/schemas/harness-connections'
import { HARNESS_DRIVER_CATALOG, isHarnessKind } from '@watchtower/shared/schemas/harness-drivers'
import {
  findHarnessInstance,
  listHarnessInstances,
  type StoredHarnessSettings,
} from '@watchtower/shared/schemas/harness-settings'
import * as Effect from 'effect/Effect'
import * as Schema from 'effect/Schema'

import { executablePathEnv } from '../process/executable.js'
import { type HarnessInfo, which } from './detect.js'
import { resolveInstalledClaudeExecutable } from './drivers/claude/executable.js'
import { liveMaintenanceHost } from './maintenance/host.js'
import { resolveMaintenanceLaunch } from './maintenance/launcher.js'
import { discoverNativeHarnessExecutables } from './native-executables.js'
import {
  ACP_SCRUBBED_ENVIRONMENT,
  claudeExtraArgs,
  DISABLED_HARNESS,
  harnessInstanceEnvironment,
  harnessInstanceRuntimeKey,
  harnessSpawnEnvironment,
  IGNORED_LAUNCH_ARGS,
  INVALID_BINARY_PATH,
  shimLaunchArgs,
  STALE_HARNESS_RUNTIME,
  UNAVAILABLE_ENVIRONMENT,
} from './runtime-settings.js'

const isAcpConnection = Schema.is(acpHarnessConnectionSchema)

export const prepareHarnessInventory = Effect.fn('prepareHarnessInventory')(function* (
  inventory: readonly HarnessInfo[],
  store: HarnessSettingsStoreService,
  detectedSettings: StoredHarnessSettings['instances'],
  pathEnv: string,
  launchers: HarnessLaunchers['Service'],
) {
  const external = listHarnessInstances(detectedSettings).flatMap<HarnessInfo>(entry =>
    !isHarnessKind(entry.driver) && (entry.enabled || entry.stored)
      ? [
          {
            instanceId: entry.instanceId,
            name: entry.driver,
            kind: entry.driver,
            displayName: entry.instance.displayName ?? HARNESS_DRIVER_CATALOG[entry.driver].label,
            bin: '',
            scrubEnv: ACP_SCRUBBED_ENVIRONMENT,
            ...(!entry.enabled ? { unavailable: { status: 'disabled' as const, message: DISABLED_HARNESS } } : {}),
          },
        ]
      : [],
  )
  return yield* Effect.forEach([...inventory, ...external], info =>
    Effect.gen(function* () {
      const kind = info.kind
      if (info.unavailable) return info
      const id = info.instanceId ?? kind
      const instance = findHarnessInstance(detectedSettings, id)
      const detectedKey = harnessInstanceRuntimeKey(instance)
      const isRuntimeCurrent = store.get.pipe(
        Effect.map(settings => harnessInstanceRuntimeKey(findHarnessInstance(settings.instances, id)) === detectedKey),
      )
      const resolveEnvironment = store
        .resolvedEnvironment(id)
        .pipe(Effect.map(environment => harnessInstanceEnvironment(instance, environment)))
      const customModelIds = store.get.pipe(
        Effect.map(
          settings => findHarnessInstance(settings.instances, id)?.config?.customModels?.map(model => model.slug) ?? [],
        ),
      )
      const environment = yield* Effect.result(resolveEnvironment)
      if (!(yield* isRuntimeCurrent)) {
        return { ...info, unavailable: { status: 'error' as const, message: STALE_HARNESS_RUNTIME } }
      }
      if (environment._tag === 'Failure') {
        return { ...info, unavailable: { status: 'error' as const, message: UNAVAILABLE_ENVIRONMENT } }
      }
      if (instance?.driver === 'acp-registry' || instance?.driver === 'antigravity') {
        const secrets = yield* Effect.result(store.resolvedSecretConfig(id))
        if (secrets._tag === 'Failure') {
          return { ...info, unavailable: { status: 'error' as const, message: UNAVAILABLE_ENVIRONMENT } }
        }
        const resolve = instance.driver === 'acp-registry' ? launchers.acpRegistry : launchers.antigravity
        const result = yield* Effect.result(
          resolve({
            instanceId: id,
            instance,
            environment: environment.success,
            secrets: secrets.success,
          }),
        )
        if (!(yield* isRuntimeCurrent)) {
          return { ...info, unavailable: { status: 'error' as const, message: STALE_HARNESS_RUNTIME } }
        }
        if (result._tag === 'Failure') {
          return { ...info, unavailable: { status: 'error' as const, message: result.failure.message } }
        }
        const launch = result.success
        const searchPath = executablePathEnv(
          harnessSpawnEnvironment([...info.scrubEnv, ...(launch.scrubEnv ?? [])], launch.env),
        )
        const command = isAbsolute(launch.command)
          ? launch.command
          : (which(launch.command, searchPath) ?? launch.command)
        const usesWindowsShim = process.platform === 'win32' && !command.toLowerCase().endsWith('.exe')
        const literalCommand =
          /^[a-z0-9_.-]+$/i.test(command) && shimLaunchArgs(command, launch.args).length === launch.args.length
        const spawn =
          usesWindowsShim && !literalCommand
            ? resolveMaintenanceLaunch(
                { ...liveMaintenanceHost(), which: cmd => which(cmd, searchPath) },
                command,
                launch.args,
              )
            : { executable: command, args: launch.args }
        if (!spawn || !isAcpConnection({ id, driverId: 'acp', command: spawn.executable, args: spawn.args })) {
          return {
            ...info,
            unavailable: { status: 'error' as const, message: 'The resolved Harness launch is invalid.' },
          }
        }
        return {
          ...info,
          bin: command,
          resolvedLaunch: { ...launch, command: spawn.executable, args: spawn.args },
          customModelIds,
          isRuntimeCurrent,
          ...(launch.warning ? { launchWarning: launch.warning } : {}),
        }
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
