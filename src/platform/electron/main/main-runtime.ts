import { tmpdir } from 'node:os'
import { join } from 'node:path'

import * as ConfigProvider from 'effect/ConfigProvider'
import * as Context from 'effect/Context'
import * as Effect from 'effect/Effect'
import * as FetchHttpClient from 'effect/http/FetchHttpClient'
import type * as HttpClient from 'effect/http/HttpClient'
import * as Layer from 'effect/Layer'
import * as ManagedRuntime from 'effect/ManagedRuntime'
import { ChildProcessSpawner } from 'effect/process/ChildProcessSpawner'
import * as Scope from 'effect/Scope'

import { HarnessLaunchers } from '@/core/ports/harness-launchers.js'
import { HarnessInstallationGate, HarnessMaintenance } from '@/core/ports/harness-maintenance.js'
import { HarnessMaintenanceEvents } from '@/core/ports/harness-maintenance-events.js'
import { HarnessSettingsStore } from '@/core/ports/harness-settings.js'
import { HarnessSetupEvents } from '@/core/ports/harness-setup-events.js'
import { CommandRunner } from '@/core/ports/process.js'
import {
  AcpRegistry,
  type AcpRegistryLauncher,
  acpRegistryLauncherLayer,
  acpRegistryLayer,
} from '@/infrastructure/agent-harnesses/acp-registry/index.js'
import {
  HarnessInstallService,
  harnessInstallServiceLayer,
} from '@/infrastructure/agent-harnesses/antigravity/install-service.js'
import { detectHarnesses, executablePathEnv, type HarnessInfo, which } from '@/infrastructure/agent-harnesses/detect.js'
import {
  HarnessSetupActivity,
  harnessSetupActivityLayer,
} from '@/infrastructure/agent-harnesses/harness-auth/activity.js'
import { HarnessAuthService, harnessAuthServiceLayer } from '@/infrastructure/agent-harnesses/harness-auth/service.js'
import { resolveBundledEntry } from '@/infrastructure/agent-harnesses/harnesses/bundled.js'
import { harnessInstallationGateLayer } from '@/infrastructure/agent-harnesses/maintenance/installation-gate.js'
import {
  harnessMaintenanceLayer,
  type HarnessMaintenanceOptions,
} from '@/infrastructure/agent-harnesses/maintenance/service.js'
import type { ProbeResult } from '@/infrastructure/agent-harnesses/probe.js'
import { prepareHarnessInventory } from '@/infrastructure/agent-harnesses/runtime-inventory.js'
import { HarnessProbe, HarnessSnapshot, harnessSnapshotLayer } from '@/infrastructure/agent-harnesses/snapshot.js'
import { AppConfig, EnvFromAppConfig } from '@/infrastructure/config/app-config.js'
import { defaultCacheDir, Env } from '@/infrastructure/config/environment.js'
import { HttpFetch } from '@/infrastructure/ingestion/fetch-utils.js'
import {
  OperationalLog,
  OperationalLogLoggerLayer,
  OperationalLogMetricLayer,
  OperationalLogTracerLayer,
} from '@/infrastructure/logging/operational-log.js'
import { NodePlatformLive, type NodePlatformServices } from '@/infrastructure/platform/platform-live.js'
import { CommandRunnerLive } from '@/infrastructure/process/command-runner.js'
import { type DesktopConfig, desktopConfig } from '@/platform/electron/main/desktop-config.js'
import { harnessLaunchersLayer } from '@/platform/electron/main/harness-launchers.js'
import { harnessSettingsMemoryLayer } from '@/platform/electron/main/harness-settings-store.js'
import { OperationalLogErrorReporterLayer } from '@/platform/electron/main/rpc/error-reporter.js'
import { LocalLedgerMcp, localLedgerMcpLayer } from '@/platform/mcp/local-ledger-mcp.js'
import type { CoachHarnessRow } from '@/shared/schemas/agents.js'
import type { HarnessAuthState } from '@/shared/schemas/harness-auth.js'
import type { HarnessInstallState } from '@/shared/schemas/harness-install.js'
import type { HarnessMaintenanceRows } from '@/shared/schemas/harness-maintenance.js'

/** Stable services available through the Electron main isolate's one runtime. */
export type MainServices =
  | NodePlatformServices
  | HttpFetch
  | Env
  | AppConfig
  | OperationalLog
  | CommandRunner
  | HarnessProbe
  | HarnessSnapshot
  | LocalLedgerMcp
  | HarnessLaunchers
  | AcpRegistry
  | HarnessInstallService
  | HarnessAuthService
  | HarnessSetupActivity
  | HarnessSettingsStore
  | HarnessMaintenanceEvents
  | HarnessMaintenance
  | HarnessInstallationGate
  | HarnessSetupEvents
export type MainRuntime<Additional = never> = ManagedRuntime.ManagedRuntime<MainServices | Additional, never>

export interface MainRuntimeOptions {
  readonly clientVersion: string
  readonly appPath: string
  /** The cache directory unless `WATCHTOWER_CACHE_DIR` overrides it (`AppConfig.paths.cacheDir`). Production passes
   *  `<userData>/cache`; the default is `~/.cache/watchtower`. */
  readonly cacheDir?: string
  readonly onHarnessChange: (rows: CoachHarnessRow[]) => void
  /** Main-owned Harness Settings (ADR 0048). Production passes the userData file store with safeStorage;
   *  the default is an in-memory store without encryption. */
  readonly harnessSettings?: Layer.Layer<HarnessSettingsStore>
  /** Launch resolvers for `acp-registry` and `antigravity` instances. Defaults to the ACP Registry launcher with
   *  Antigravity unavailable; it may use the `AcpRegistryLauncher` composed below. */
  readonly harnessLaunchers?: Layer.Layer<HarnessLaunchers, never, AcpRegistryLauncher>
  /** Where the ACP Registry keeps its index cache and prepared agents (Electron userData). Production passes it;
   *  composition tests fall back to a folder under the OS temp directory. */
  readonly acpRegistryUserDataDir?: string
  /** Where the managed Antigravity runtime and sign-in state live (Electron userData). Production passes it;
   *  composition tests fall back to a folder under the OS temp directory. */
  readonly harnessUserDataDir?: string
  /** Lifecycle push for Harness Maintenance rows (`HarnessMaintenanceChanged`). */
  readonly onHarnessMaintenanceChange?: (rows: HarnessMaintenanceRows) => void
  readonly onHarnessUpdated?: NonNullable<HarnessMaintenanceOptions['onUpdated']>
  /** Lifecycle push for Managed Runtime install states (`HarnessInstallChanged`, ADR 0049). */
  readonly onHarnessInstallChange?: (state: HarnessInstallState) => void
  /** Lifecycle push for Harness Instance sign-in states (`HarnessAuthChanged`, ADR 0049). */
  readonly onHarnessAuthChange?: (state: HarnessAuthState) => void
}

/** Focused overrides for composition tests. Production uses the live detector and probe. */
export interface MainRuntimeOverrides {
  readonly detect?: (pathEnv: string | undefined) => Promise<HarnessInfo[]>
  readonly probe?: (info: HarnessInfo, clientVersion: string) => Effect.Effect<ProbeResult>
  readonly readPath?: () => string | undefined
  readonly configProvider?: ConfigProvider.ConfigProvider
  readonly platform?: Layer.Layer<NodePlatformServices>
  /** HTTP client of the ACP Registry (index and agent downloads). Defaults to fetch. */
  readonly httpClient?: Layer.Layer<HttpClient.HttpClient>
}

type MainBaseServices = NodePlatformServices | HttpFetch | Env | AppConfig | OperationalLog

/** Shared main-process dependencies with no Electron or harness state. */
function mainLive(
  configProvider: ConfigProvider.ConfigProvider,
  platform: Layer.Layer<NodePlatformServices> = NodePlatformLive,
  cacheDir: string = defaultCacheDir(),
): Layer.Layer<MainBaseServices> {
  const config = Layer.succeed(ConfigProvider.ConfigProvider, configProvider)
  // The environment is read once, into AppConfig; Env is a view of it.
  const appConfig = AppConfig.layer(cacheDir).pipe(Layer.provide(config))
  return Layer.mergeAll(
    platform,
    HttpFetch.layer.pipe(Layer.provide(FetchHttpClient.layer)),
    EnvFromAppConfig.pipe(Layer.provideMerge(appConfig)),
    OperationalLog.layer,
    config,
    // The main isolate owns these references; child work inherits this context.
    OperationalLogLoggerLayer,
    OperationalLogMetricLayer,
    OperationalLogTracerLayer('main'),
    // Defects that reach a reporting boundary (an RpcServer request outside a handler's own boundary).
    OperationalLogErrorReporterLayer,
  )
}

/**
 * The main isolate's one ConfigProvider. It reads the live `process.env` object, which keeps Node's case-insensitive
 * lookup on Windows (`Path`/`PATH`, `ProgramData`/`PROGRAMDATA`); `ConfigProvider.fromEnv()` copies the
 * environment into a plain object and loses it. Empty strings stay values, as a bare `process.env` read saw them.
 */
export const mainConfigProvider: ConfigProvider.ConfigProvider = ConfigProvider.fromEnvRecord(process.env, {
  preserveEmptyStrings: true,
})

export const MainLive: Layer.Layer<MainBaseServices> = mainLive(mainConfigProvider)

/** The Electron shell's launch settings, read synchronously for module-level wiring in the main entry. */
export function loadDesktopConfig(configProvider: ConfigProvider.ConfigProvider = mainConfigProvider): DesktopConfig {
  return Effect.runSync(desktopConfig.parse(configProvider))
}

/** Compose the main process's actual app-version-aware, scoped harness snapshot. */
export function makeMainLive(
  options: MainRuntimeOptions,
  overrides: MainRuntimeOverrides = {},
): Layer.Layer<MainServices> {
  const mainServices =
    overrides.configProvider || overrides.platform || options.cacheDir !== undefined
      ? mainLive(overrides.configProvider ?? mainConfigProvider, overrides.platform, options.cacheDir)
      : MainLive
  const commandRunner = CommandRunnerLive.pipe(Layer.provide(mainServices))
  const probeImpl = overrides.probe
  const probe = probeImpl
    ? HarnessProbe.layerWithProbe(info => probeImpl(info, options.clientVersion))
    : HarnessProbe.layerWithClientVersion(options.clientVersion)
  const probeAndRunner = probe.pipe(Layer.provideMerge(commandRunner))
  const harnessSettings = options.harnessSettings ?? harnessSettingsMemoryLayer()
  const acpRegistry = acpRegistryLayer({
    userDataDir: options.acpRegistryUserDataDir ?? join(tmpdir(), 'watchtower-acp-registry'),
  }).pipe(
    Layer.provide(
      Layer.mergeAll(mainServices, probeAndRunner, harnessSettings, overrides.httpClient ?? FetchHttpClient.layer),
    ),
  )
  const harnessLaunchers = (options.harnessLaunchers ?? harnessLaunchersLayer()).pipe(
    Layer.provide(acpRegistryLauncherLayer.pipe(Layer.provide(acpRegistry))),
  )
  const snapshot = Layer.unwrap(
    Effect.gen(function* () {
      const settings = yield* HarnessSettingsStore
      const launchers = yield* HarnessLaunchers
      const spawner = yield* ChildProcessSpawner
      return harnessSnapshotLayer({
        detect:
          overrides.detect ??
          (pathEnv =>
            Effect.gen(function* () {
              const { instances } = yield* settings.get
              const path = pathEnv ?? ''
              const inventory = yield* Effect.tryPromise(() =>
                detectHarnesses({
                  settings: instances,
                  commandExists: command => which(command, path),
                  resolveBundled: spec => resolveBundledEntry(spec, options.appPath),
                  resolveNativeCodex: () => which('codex', path),
                }),
              )
              return yield* prepareHarnessInventory(inventory, settings, instances, path, launchers)
            }).pipe(Effect.provideService(ChildProcessSpawner, spawner))),
        onChange: options.onHarnessChange,
        ...(overrides.readPath || !overrides.configProvider
          ? { readPath: overrides.readPath ?? executablePathEnv }
          : {}),
      })
    }),
  ).pipe(Layer.provideMerge(Layer.mergeAll(mainServices, probeAndRunner, harnessSettings, harnessLaunchers)))

  const localLedgerMcp = Layer.unwrap(
    Effect.context<Layer.Success<typeof mainServices>>().pipe(
      Effect.map(context => localLedgerMcpLayer(Effect.runPromiseWith(Context.omit(Scope.Scope)(context)))),
    ),
  ).pipe(Layer.provide(mainServices))

  const maintenanceEvents = options.onHarnessMaintenanceChange
    ? HarnessMaintenanceEvents.fromCallback(options.onHarnessMaintenanceChange)
    : HarnessMaintenanceEvents.noop

  const maintenance = Layer.unwrap(
    Effect.map(HarnessSnapshot, harnessSnapshot =>
      harnessMaintenanceLayer({
        appRoot: options.appPath,
        resolveBundled: spec => resolveBundledEntry(spec, options.appPath),
        onUpdated:
          options.onHarnessUpdated ?? (() => harnessSnapshot.refresh({ afterInFlight: true }).pipe(Effect.asVoid)),
      }),
    ),
  ).pipe(Layer.provideMerge(harnessInstallationGateLayer), Layer.provide(Layer.merge(snapshot, maintenanceEvents)))

  const setupEvents = HarnessSetupEvents.fromCallbacks({
    onInstallChange: options.onHarnessInstallChange ?? (() => undefined),
    onAuthChange: options.onHarnessAuthChange ?? (() => undefined),
  })

  // Managed Runtime install and sign-in (ADR 0049). Both refresh the snapshot once their state changes the inventory.
  const harnessUserData = options.harnessUserDataDir ?? join(tmpdir(), 'watchtower-harnesses')
  const harnessSetup = Layer.unwrap(
    Effect.map(HarnessSnapshot, harnessSnapshot => {
      const refresh = harnessSnapshot.refresh({ afterInFlight: true }).pipe(Effect.asVoid, Effect.ignore)
      return Layer.mergeAll(
        harnessInstallServiceLayer({ userData: harnessUserData, onChanged: refresh }),
        harnessAuthServiceLayer({ userData: harnessUserData, onChanged: () => refresh }),
      )
    }),
  ).pipe(Layer.provideMerge(harnessSetupActivityLayer), Layer.provide(Layer.mergeAll(snapshot, setupEvents)))

  return Layer.mergeAll(
    snapshot,
    localLedgerMcp,
    maintenanceEvents,
    maintenance,
    setupEvents,
    acpRegistry,
    harnessSetup,
  )
}

/** The only runtime constructor for this isolate. The root may add scoped
 * Electron services without importing Electron into the shared composition;
 * disposing the runtime closes both graphs together. */
export function makeMainRuntime(options: MainRuntimeOptions, overrides?: MainRuntimeOverrides): MainRuntime
export function makeMainRuntime<Additional>(
  options: MainRuntimeOptions,
  overrides: MainRuntimeOverrides,
  additional: Layer.Layer<Additional, never, MainServices>,
): MainRuntime<Additional>
export function makeMainRuntime<Additional>(
  options: MainRuntimeOptions,
  overrides: MainRuntimeOverrides = {},
  additional?: Layer.Layer<Additional, never, MainServices>,
): MainRuntime<Additional> | MainRuntime {
  const main = makeMainLive(options, overrides)
  return additional ? ManagedRuntime.make(additional.pipe(Layer.provideMerge(main))) : ManagedRuntime.make(main)
}
