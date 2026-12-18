import { tmpdir } from 'node:os'
import { join } from 'node:path'

import type { FileWriter } from '@watchtower/core/ports/file-writer'
import { HarnessLaunchers } from '@watchtower/core/ports/harness-launchers'
import { HarnessInstallationGate, HarnessMaintenance } from '@watchtower/core/ports/harness-maintenance'
import { HarnessMaintenanceEvents } from '@watchtower/core/ports/harness-maintenance-events'
import { HarnessSettingsStore } from '@watchtower/core/ports/harness-settings'
import { HarnessSetupEvents } from '@watchtower/core/ports/harness-setup-events'
import { CommandRunner } from '@watchtower/core/ports/process'
import {
  AcpRegistry,
  type AcpRegistryLauncher,
  acpRegistryLauncherLayer,
  acpRegistryLayer,
} from '@watchtower/infrastructure/agent-harnesses/acp-registry/index'
import {
  HarnessInstallService,
  harnessInstallServiceLayer,
} from '@watchtower/infrastructure/agent-harnesses/antigravity/install-service'
import {
  detectHarnesses,
  executablePathEnv,
  type HarnessInfo,
  which,
} from '@watchtower/infrastructure/agent-harnesses/detect'
import {
  HarnessSetupActivity,
  harnessSetupActivityLayer,
} from '@watchtower/infrastructure/agent-harnesses/harness-auth/activity'
import {
  HarnessAuthService,
  harnessAuthServiceLayer,
} from '@watchtower/infrastructure/agent-harnesses/harness-auth/service'
import { resolveBundledEntry } from '@watchtower/infrastructure/agent-harnesses/harnesses/bundled'
import { harnessInstallationGateLayer } from '@watchtower/infrastructure/agent-harnesses/maintenance/installation-gate'
import { harnessMaintenanceLayer } from '@watchtower/infrastructure/agent-harnesses/maintenance/service'
import type { ProbeResult } from '@watchtower/infrastructure/agent-harnesses/probe'
import { prepareHarnessInventory } from '@watchtower/infrastructure/agent-harnesses/runtime-inventory'
import {
  HarnessProbe,
  HarnessSnapshot,
  harnessSnapshotLayer,
} from '@watchtower/infrastructure/agent-harnesses/snapshot'
import { AppConfig } from '@watchtower/infrastructure/config/app-config'
import { defaultCacheDir } from '@watchtower/infrastructure/config/environment'
import { FileWriterLive } from '@watchtower/infrastructure/filesystem/file-writer-live'
import { HttpFetch } from '@watchtower/infrastructure/ingestion/fetch-utils'
import {
  OperationalLog,
  OperationalLogLoggerLayer,
  OperationalLogMetricLayer,
  OperationalLogTracerLayer,
} from '@watchtower/infrastructure/logging/operational-log'
import { NodePlatformLive, type NodePlatformServices } from '@watchtower/infrastructure/platform/platform-live'
import { withBoundedRelease } from '@watchtower/infrastructure/process/bounded-release'
import { CommandRunnerLive } from '@watchtower/infrastructure/process/command-runner'
import type { CoachHarnessRow } from '@watchtower/shared/schemas/agents'
import type { HarnessAuthState } from '@watchtower/shared/schemas/harness-auth'
import type { HarnessInstallState } from '@watchtower/shared/schemas/harness-install'
import type { HarnessMaintenanceRows } from '@watchtower/shared/schemas/harness-maintenance'
import * as ConfigProvider from 'effect/ConfigProvider'
import * as Context from 'effect/Context'
import * as Effect from 'effect/Effect'
import * as FetchHttpClient from 'effect/http/FetchHttpClient'
import type * as HttpClient from 'effect/http/HttpClient'
import * as Layer from 'effect/Layer'
import * as ManagedRuntime from 'effect/ManagedRuntime'
import * as Option from 'effect/Option'
import { ChildProcessSpawner } from 'effect/process/ChildProcessSpawner'
import * as Scope from 'effect/Scope'

import { type DesktopConfig, desktopConfig } from '@/platform/electron/main/desktop-config.js'
import { harnessLaunchersLayer } from '@/platform/electron/main/harness-launchers.js'
import { HarnessSettingsRefresh } from '@/platform/electron/main/harness-settings-refresh.js'
import { harnessSettingsMemoryLayer } from '@/platform/electron/main/harness-settings-store.js'
import { LifecycleEvents } from '@/platform/electron/main/lifecycle-events.js'
import { OperationalLogErrorReporterLayer } from '@/platform/electron/main/rpc/error-reporter.js'
import { guardSpawner, ShutdownGate } from '@/platform/electron/main/shutdown-gate.js'
import { LocalLedgerMcp, localLedgerMcpLayer } from '@/platform/mcp/local-ledger-mcp.js'

/** Stable services available through the Electron main isolate's one runtime. */
export type MainServices =
  | NodePlatformServices
  | ShutdownGate
  | FileWriter
  | HttpFetch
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
  | LifecycleEvents
  | HarnessSettingsRefresh
export type MainRuntime<Additional = never> = ManagedRuntime.ManagedRuntime<MainServices | Additional, never>

export interface MainRuntimeOptions {
  readonly clientVersion: string
  /** Where bundled harness packages are installed: `<appPath>/node_modules` holds them (see `dependencyRoot`). */
  readonly appPath: string
  /** The cache directory unless `WATCHTOWER_CACHE_DIR` overrides it (`AppConfig.paths.cacheDir`). Production passes
   *  `<userData>/cache`; the default is `~/.cache/watchtower`. */
  readonly cacheDir?: string
  /** Observes harness detection rows. They are published as `HarnessesChanged` on {@link LifecycleEvents} either way. */
  readonly onHarnessChange?: (rows: CoachHarnessRow[]) => void
  /** Main-owned Harness Settings (ADR 0048). Production passes the userData file store with safeStorage, publishing
   *  its changes on {@link LifecycleEvents}; the default is an in-memory store without encryption. */
  readonly harnessSettings?: Layer.Layer<HarnessSettingsStore, never, LifecycleEvents>
  /** Launch resolvers for `acp-registry` and `antigravity` instances. Defaults to the ACP Registry launcher with
   *  Antigravity unavailable; it may use the `AcpRegistryLauncher` composed below. */
  readonly harnessLaunchers?: Layer.Layer<HarnessLaunchers, never, AcpRegistryLauncher>
  /** Where the ACP Registry keeps its index cache and prepared agents (Electron userData). Production passes it;
   *  composition tests fall back to a folder under the OS temp directory. */
  readonly acpRegistryUserDataDir?: string
  /** Where the managed Antigravity runtime and sign-in state live (Electron userData). Production passes it;
   *  composition tests fall back to a folder under the OS temp directory. */
  readonly harnessUserDataDir?: string
  /** Observes Harness Maintenance rows, also published as `HarnessMaintenanceChanged` on {@link LifecycleEvents}. */
  readonly onHarnessMaintenanceChange?: (rows: HarnessMaintenanceRows) => void
  /** Observes Managed Runtime install states, also published as `HarnessInstallChanged` (ADR 0049). */
  readonly onHarnessInstallChange?: (state: HarnessInstallState) => void
  /** Observes Harness Instance sign-in states, also published as `HarnessAuthChanged` (ADR 0049). */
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

type MainBaseServices = NodePlatformServices | FileWriter | HttpFetch | AppConfig | OperationalLog | ShutdownGate

/** Shared main-process dependencies with no Electron or harness state. */
function mainLive(
  configProvider: ConfigProvider.ConfigProvider,
  platform: Layer.Layer<NodePlatformServices> = NodePlatformLive,
  cacheDir: string = defaultCacheDir(),
): Layer.Layer<MainBaseServices> {
  const config = Layer.succeed(ConfigProvider.ConfigProvider, configProvider)
  // The environment is read once, into AppConfig.
  const appConfig = AppConfig.layer(cacheDir).pipe(Layer.provide(config))
  const shutdownGate = ShutdownGate.layer
  // Every process the main isolate starts goes through this spawner: refused once the quit begins, and each child's
  // release bounded, so a stuck `taskkill` cannot hold the scope that owns the child.
  const spawner = Layer.effect(
    ChildProcessSpawner,
    Effect.gen(function* () {
      const gate = yield* ShutdownGate
      return guardSpawner(withBoundedRelease(yield* ChildProcessSpawner), gate)
    }),
  ).pipe(Layer.provide(Layer.merge(platform, shutdownGate)))
  return Layer.mergeAll(
    platform,
    // After `platform`, so this spawner replaces the platform's own.
    spawner,
    shutdownGate,
    FileWriterLive.pipe(Layer.provide(platform)),
    HttpFetch.layer.pipe(Layer.provide(FetchHttpClient.layer)),
    appConfig,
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

/** A Promise runner over the main services, captured from the graph, for Promise-only APIs (MCP request handlers)
 *  used inside it. Layers capture it instead of calling back into the runtime that builds them. */
export const capturePromiseRunner: Effect.Effect<
  <A, E>(effect: Effect.Effect<A, E>) => Promise<A>,
  never,
  MainServices
> = Effect.map(Effect.context<MainServices>(), context => {
  const run = Effect.runPromiseWith(Context.omit(Scope.Scope)(context))
  return <A, E>(effect: Effect.Effect<A, E>): Promise<A> => run(effect)
})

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
  const unguardedProbe = probeImpl
    ? HarnessProbe.layerWithProbe(info => probeImpl(info, options.clientVersion))
    : HarnessProbe.layerWithClientVersion(options.clientVersion).pipe(Layer.provide(commandRunner))
  // The ACP probe spawns its child directly, not through the guarded spawner: the quit interrupts it here instead.
  const probe = Layer.effect(
    HarnessProbe,
    Effect.gen(function* () {
      const gate = yield* ShutdownGate
      const inner = yield* HarnessProbe
      return HarnessProbe.of({ probe: info => gate.guard(inner.probe(info)) })
    }),
  ).pipe(Layer.provide(Layer.merge(unguardedProbe, mainServices)))
  const probeAndRunner = Layer.merge(probe, commandRunner)
  const lifecycleEvents = LifecycleEvents.layer
  const harnessSettings = (options.harnessSettings ?? harnessSettingsMemoryLayer()).pipe(Layer.provide(lifecycleEvents))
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
      const lifecycle = yield* LifecycleEvents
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
        onChange: rows => {
          lifecycle.publishUnsafe({ _tag: 'HarnessesChanged', rows })
          options.onHarnessChange?.(rows)
        },
        ...(overrides.readPath || !overrides.configProvider
          ? { readPath: overrides.readPath ?? executablePathEnv }
          : {}),
      })
    }),
  ).pipe(
    Layer.provideMerge(
      Layer.mergeAll(mainServices, probeAndRunner, harnessSettings, harnessLaunchers, lifecycleEvents),
    ),
  )

  const localLedgerMcp = Layer.unwrap(
    Effect.context<Layer.Success<typeof mainServices>>().pipe(
      Effect.map(context => localLedgerMcpLayer(Effect.runPromiseWith(Context.omit(Scope.Scope)(context)))),
    ),
  ).pipe(Layer.provide(mainServices))

  // Observers never fail the publish: a throwing callback is dropped as a defect, as the callback ports did.
  const observe = (notify: () => void) => Effect.sync(notify).pipe(Effect.catchDefect(() => Effect.void))
  const maintenanceEvents = Layer.effect(
    HarnessMaintenanceEvents,
    Effect.map(LifecycleEvents, lifecycle =>
      HarnessMaintenanceEvents.of({
        publish: rows =>
          lifecycle
            .publish({ _tag: 'HarnessMaintenanceChanged', rows })
            .pipe(Effect.andThen(observe(() => options.onHarnessMaintenanceChange?.(rows)))),
      }),
    ),
  ).pipe(Layer.provide(lifecycleEvents))

  const settingsRefresh = HarnessSettingsRefresh.layer
  const maintenance = Layer.unwrap(
    Effect.gen(function* () {
      const harnessSnapshot = yield* HarnessSnapshot
      const refresh = yield* HarnessSettingsRefresh
      return harnessMaintenanceLayer({
        appRoot: options.appPath,
        resolveBundled: spec => resolveBundledEntry(spec, options.appPath),
        // The Workspace host installs the full Harness Settings refresh; without it only the snapshot is re-read.
        onUpdated: () =>
          Effect.flatMap(
            refresh.current,
            Option.match({
              onNone: () => harnessSnapshot.refresh({ afterInFlight: true }).pipe(Effect.asVoid),
              onSome: installed => installed,
            }),
          ),
      })
    }),
  ).pipe(
    Layer.provideMerge(harnessInstallationGateLayer),
    Layer.provide(Layer.mergeAll(snapshot, maintenanceEvents, settingsRefresh)),
  )

  const setupEvents = Layer.effect(
    HarnessSetupEvents,
    Effect.map(LifecycleEvents, lifecycle =>
      HarnessSetupEvents.of({
        publishInstall: state =>
          lifecycle
            .publish({ _tag: 'HarnessInstallChanged', state })
            .pipe(Effect.andThen(observe(() => options.onHarnessInstallChange?.(state)))),
        publishAuth: state =>
          lifecycle
            .publish({ _tag: 'HarnessAuthChanged', state })
            .pipe(Effect.andThen(observe(() => options.onHarnessAuthChange?.(state)))),
      }),
    ),
  ).pipe(Layer.provide(lifecycleEvents))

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
    lifecycleEvents,
    settingsRefresh,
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
