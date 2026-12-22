import {
  HarnessInstallationGate,
  type HarnessInstanceMaintenanceRow,
  HarnessMaintenance,
  HarnessMaintenanceError,
} from '@watchtower/core/ports/harness-maintenance'
import { HarnessMaintenanceEvents } from '@watchtower/core/ports/harness-maintenance-events'
import { HarnessSettingsStore } from '@watchtower/core/ports/harness-settings'
import { type CommandError, CommandRunner } from '@watchtower/core/ports/process'
import { isHarnessKind, resolveInstanceEnabled } from '@watchtower/shared/schemas/harness-drivers'
import type { HarnessUpdateState, HarnessVersionAdvisory } from '@watchtower/shared/schemas/harness-maintenance'
import {
  findHarnessInstance,
  type HarnessInstanceView,
  type HarnessKind,
} from '@watchtower/shared/schemas/harness-settings'
import * as DateTime from 'effect/DateTime'
import * as Duration from 'effect/Duration'
import * as Effect from 'effect/Effect'
import * as Exit from 'effect/Exit'
import * as FiberHandle from 'effect/FiberHandle'
import * as Layer from 'effect/Layer'
import * as Option from 'effect/Option'
import * as Ref from 'effect/Ref'
import * as Schedule from 'effect/Schedule'
import * as Semaphore from 'effect/Semaphore'
import * as Stream from 'effect/Stream'

import { harnessSpecs } from '../harnesses/index.js'
import type { HarnessSpec } from '../harnesses/types.js'
import { resolveHarnessBinaryPath } from '../runtime-settings.js'
import { liveMaintenanceHost, type MaintenanceHost, resolveShimTarget } from './host.js'
import { latestCacheKey, lookupLatestVersion, makeLatestVersionCache } from './latest.js'
import { probeMaintenanceCommand, resolveMaintenanceExecutable, resolveMaintenanceLaunch } from './launcher.js'
import { makeOutputCollector, outputTail } from './output.js'
import {
  type HarnessInstallation,
  type HarnessLocation,
  installationPath,
  normalizePath,
  resolveInstallation,
  sameInstallation,
  type UpdateCommand,
} from './ownership.js'
import { compareVersions, parseVersion } from './versions.js'

export const HARNESS_UPDATE_TIMEOUT = Duration.minutes(30)
export const AUTOMATIC_CHECK_INTERVAL = Duration.hours(4)
export const AUTOMATIC_CHECK_DELAY = Duration.seconds(15)
const VERSION_PROBE_TIMEOUT_MS = 10_000

export const UPDATE_MESSAGES = {
  queued: 'Waiting for another harness update to finish.',
  checking: 'Checking the installation.',
  changed: 'Harness installation changed. Refresh and try again.',
  current: 'Already up to date.',
  draining: 'Waiting for running agent sessions to finish.',
  verifying: 'Verifying the installed version.',
  succeeded: 'Harness updated.',
  unchanged: 'The update finished, but the installed version did not change.',
  behind: 'The update finished, but the installed version is still behind the latest version.',
  missing: 'The Harness binary could not be found after the update.',
  unverified: 'The installed Harness version could not be verified.',
  failed: 'The Harness update failed.',
  spawn: 'The Harness update process could not be started.',
  stream: 'The Harness update process output could not be read.',
  timeout: 'The update timed out after 30 minutes.',
  unsafe: 'The update command cannot be run safely through a Windows shim.',
  stopped: 'Update stopped before it finished.',
} as const

export interface HarnessMaintenanceOptions {
  /** Filesystem / PATH facts; tests inject a fake. */
  readonly host?: Partial<MaintenanceHost> & {
    readonly resolveBinaryOverride?: (path: string) => string | undefined
  }
  /** Resolves a spec's bundled ACP server under the app (the detection resolver). */
  readonly resolveBundled?: (spec: HarnessSpec) => string | null
  /** Watchtower's own install root; a CLI resolved below its node_modules is bundled. */
  readonly appRoot?: string
  /** Refreshes the catalog under the exclusive permit. Must never take the installation gate. */
  readonly onUpdated?: (instanceId: string) => Effect.Effect<void, unknown>
  readonly automaticCheckDelay?: Duration.Input
  /** Spec list override for tests. */
  readonly specs?: readonly HarnessSpec[]
}

interface CommandOutcome {
  readonly failure: CommandError['reason'] | 'unsafe' | 'failed' | null
  readonly tail: string | null
  readonly detail: string | null
}

const isoNow = Effect.map(DateTime.now, DateTime.formatIso)

type RuntimeSettings = Pick<HarnessInstanceView, 'driver' | 'displayName' | 'enabled'> & {
  readonly config?: { readonly binaryPath?: string }
}

function sameRuntime(a: RuntimeSettings | undefined, b: RuntimeSettings | undefined): boolean {
  return (
    a?.driver === b?.driver &&
    a?.displayName === b?.displayName &&
    (a && resolveInstanceEnabled(a)) === (b && resolveInstanceEnabled(b)) &&
    a?.config?.binaryPath === b?.config?.binaryPath
  )
}

function kindState(
  status: HarnessUpdateState['status'],
  startedAt: string | null,
  finishedAt: string | null,
  message: string,
  outputTail: string | null = null,
): HarnessUpdateState {
  return { status, startedAt, finishedAt, message, outputTail }
}

function runningMessage(installation: HarnessInstallation, spec: HarnessSpec): string {
  const pkg = spec.maintenance?.npmPackage
  switch (installation.ownership) {
    case 'npm':
      return `Running npm install -g ${pkg}@latest…`
    case 'pnpm':
    case 'bun':
      return `Running ${installation.ownership} add -g ${pkg}@latest…`
    case 'yarn':
      return `Running yarn global add ${pkg}@latest…`
    case 'brew':
      return 'Running brew upgrade…'
    default:
      return 'Running the Harness updater…'
  }
}

function deriveAdvisory(
  installation: HarnessInstallation,
  currentVersion: string | null,
  latestVersion: string | null,
): HarnessVersionAdvisory {
  const status =
    currentVersion === null || latestVersion === null
      ? 'unknown'
      : compareVersions(currentVersion, latestVersion) < 0
        ? 'behind_latest'
        : 'current'
  return {
    status,
    ownership: installation.ownership,
    currentVersion,
    latestVersion,
    updateCommand: installation.update?.display ?? installation.manualCommand,
    canUpdate: installation.update !== null,
    ...(installation.manualReason ? { manualReason: installation.manualReason } : {}),
  }
}

function underAppRoot(path: string, appRoot: string | undefined): boolean {
  if (!appRoot) return false
  const root = normalizePath(appRoot).replace(/\/+$/, '')
  const normalized = normalizePath(path)
  return [root, `${root}.unpacked`].some(dir => normalized.startsWith(`${dir}/node_modules/`))
}

export const makeHarnessMaintenance = Effect.fn('makeHarnessMaintenance')(function* (
  options: HarnessMaintenanceOptions = {},
) {
  const runner = yield* CommandRunner
  const settingsStore = yield* HarnessSettingsStore
  const events = yield* HarnessMaintenanceEvents
  const gate = yield* HarnessInstallationGate
  const serviceScope = yield* Effect.scope
  const host: MaintenanceHost = { ...liveMaintenanceHost(), ...options.host }
  const resolveOverride = options.host?.resolveBinaryOverride ?? resolveHarnessBinaryPath
  const specs = new Map(
    (options.specs ?? harnessSpecs)
      .filter((spec): spec is HarnessSpec & { kind: HarnessKind } => isHarnessKind(spec.kind) && !!spec.maintenance)
      .map(spec => [spec.kind, spec]),
  )
  const cache = yield* makeLatestVersionCache
  const rows = yield* Ref.make(new Map<string, HarnessInstanceMaintenanceRow>())
  const revisions = new Map<string, { checks: number; runtime: number }>()
  const revisionsFor = (id: string) => revisions.get(id) ?? { checks: 0, runtime: 0 }
  const running = yield* Ref.make(new Set<string>())
  const locks = new Map<string, Semaphore.Semaphore>()
  const lockFor = (key: string) =>
    Effect.sync(() => {
      const existing = locks.get(key)
      if (existing) return existing
      const lock = Semaphore.makeUnsafe(1)
      locks.set(key, lock)
      return lock
    })
  const provideRunner = Effect.provideService(CommandRunner, runner)

  const snapshot = Effect.gen(function* () {
    const instances = yield* settingsStore.instances
    const current = yield* Ref.get(rows)
    return instances.flatMap(({ instanceId, driver, enabled }) => {
      const row = current.get(instanceId)
      return enabled && row?.driver === driver ? [row] : []
    })
  })
  const publish = Effect.flatMap(snapshot, list => events.publish(list))
  const invalidateInstances = (ids: readonly string[], runtimeChanged = false) =>
    Ref.update(rows, current => {
      const next = new Map(current)
      for (const id of ids) {
        const { checks, runtime } = revisionsFor(id)
        revisions.set(id, { checks: checks + 1, runtime: runtime + (runtimeChanged ? 1 : 0) })
        const status = current.get(id)?.updateState?.status
        if (runtimeChanged || (status !== 'queued' && status !== 'running')) next.delete(id)
      }
      return next
    }).pipe(Effect.andThen(cache.invalidate()), Effect.andThen(publish))
  const invalidate = (id?: string) =>
    id === undefined
      ? settingsStore.instances.pipe(
          Effect.flatMap(instances => invalidateInstances(instances.map(entry => entry.instanceId))),
        )
      : invalidateInstances([id])

  /** The user's CLI for this kind: the binary-path override, else the maintenance binary or spawn target on
   *  PATH, else the bundled ACP server. Null when disabled or not found. */
  const locate = (spec: HarnessSpec & { kind: HarnessKind }, settings: RuntimeSettings) => {
    if (!resolveInstanceEnabled(settings)) return null
    const at = (commandPath: string, bundled = false): HarnessLocation => {
      const realPath = resolveShimTarget(commandPath, host) ?? host.realpath(commandPath)
      return { commandPath, realPath, bundled: bundled || underAppRoot(realPath, options.appRoot) }
    }
    if (settings.config?.binaryPath !== undefined) {
      const override = resolveOverride(settings.config.binaryPath)
      return override ? at(override) : null
    }
    const commands = [...(spec.maintenance?.binary ? [spec.maintenance.binary] : []), ...spec.commands]
    for (const command of commands) {
      const found = host.which(command)
      if (found) return at(found)
    }
    const bundled = options.resolveBundled?.(spec)
    return bundled ? at(bundled, true) : null
  }

  const probeVersion = (spec: HarnessSpec, location: HarnessLocation) =>
    location.bundled
      ? Effect.succeed(host.packageVersion(location.realPath))
      : probeMaintenanceCommand(host, location.commandPath, spec.maintenance?.versionArgs ?? ['--version'], {
          timeoutMs: VERSION_PROBE_TIMEOUT_MS,
        }).pipe(
          provideRunner,
          Effect.map(result => (result?.exitCode === 0 ? parseVersion(result.stdout) : null)),
        )

  const inspect = Effect.fn('HarnessMaintenance.inspect')(function* (
    spec: HarnessSpec & { kind: HarnessKind },
    id: string,
    fresh: boolean,
    revision: number,
    settings: RuntimeSettings,
  ) {
    const location = locate(spec, settings)
    if (!location) return null
    const installation = yield* resolveInstallation(spec.kind, spec.maintenance ?? {}, location, host).pipe(
      provideRunner,
    )
    const currentVersion = yield* probeVersion(spec, location)
    const key = latestCacheKey(installation.latest)
    const latestVersion =
      key && revision === revisionsFor(id).checks
        ? yield* cache.get(
            `${id}\0${revision}\0${key}`,
            lookupLatestVersion(installation.latest, currentVersion, host).pipe(provideRunner),
            { fresh },
          )
        : null
    const command = installation.update?.executable
    const updater = command && (resolveMaintenanceExecutable(host, command) ?? command)
    return { location, installation, updater, advisory: deriveAdvisory(installation, currentVersion, latestVersion) }
  })

  const checkInstance = Effect.fn('HarnessMaintenance.checkInstance')(function* (id: string, fresh: boolean) {
    const revision = revisionsFor(id).checks
    const settings = findHarnessInstance((yield* settingsStore.get).instances, id)
    const spec = settings && isHarnessKind(settings.driver) ? specs.get(settings.driver) : undefined
    const inspected = spec && settings ? yield* inspect(spec, id, fresh, revision, settings) : null
    const checkedAt = yield* isoNow
    const actual = findHarnessInstance((yield* settingsStore.get).instances, id)
    return yield* Ref.modify(rows, current => {
      if (revision !== revisionsFor(id).checks || !sameRuntime(settings, actual)) return [false, current]
      if (!inspected || !spec) {
        const status = current.get(id)?.updateState?.status
        if (status === 'queued' || status === 'running') return [false, current]
        const next = new Map(current)
        next.delete(id)
        return [false, next]
      }
      return [
        true,
        new Map(current).set(id, {
          instanceId: id,
          driver: spec.kind,
          displayName: settings?.displayName ?? spec.displayName,
          advisory: inspected.advisory,
          updateState: current.get(id)?.updateState ?? null,
          checkedAt,
        }),
      ]
    })
  })

  const checkAll = Effect.fn('HarnessMaintenance.checkAll')(function* (fresh: boolean) {
    const instances = yield* settingsStore.instances
    yield* Effect.forEach(
      instances.filter(({ driver, enabled }) => enabled && isHarnessKind(driver) && specs.has(driver)),
      ({ instanceId }) => checkInstance(instanceId, fresh),
      { concurrency: 4, discard: true },
    )
    yield* publish
  })

  const check = Effect.fn('HarnessMaintenance.check')(function* (id?: string) {
    if (id === undefined) {
      yield* checkAll(true)
      return yield* snapshot
    }
    const checked = yield* checkInstance(id, true)
    yield* publish
    if (!checked) return yield* new HarnessMaintenanceError({ code: 'not-detected' })
    return yield* snapshot
  })

  const runCommand = Effect.fn('HarnessMaintenance.runCommand')(function* (command: UpdateCommand, updater: string) {
    const launch = resolveMaintenanceLaunch(host, updater, command.args)
    if (!launch) return { failure: 'unsafe', tail: null, detail: null } satisfies CommandOutcome

    const stdout = makeOutputCollector()
    const stderr = makeOutputCollector()
    const collect = Effect.scoped(
      Effect.gen(function* () {
        const handle = yield* runner.start(launch.executable, launch.args, {
          pipeStderr: true,
          ...(command.env ? { env: { ...command.env }, extendEnv: true } : {}),
        })
        const [exitCode] = yield* Effect.all(
          [
            handle.exitCode,
            Stream.runForEach(handle.stdout, chunk => Effect.sync(() => stdout.push(chunk))),
            Stream.runForEach(handle.stderr, chunk => Effect.sync(() => stderr.push(chunk))),
            Stream.runDrain(handle.all),
          ],
          { concurrency: 'unbounded' },
        )
        return exitCode === 0 ? null : ('failed' as const)
      }),
    )
    const failure = yield* collect.pipe(
      Effect.timeoutOption(HARNESS_UPDATE_TIMEOUT),
      Effect.map(result => (Option.isSome(result) ? result.value : ('timeout' as const))),
      Effect.catch(error => Effect.succeed(error.reason)),
    )
    return {
      failure,
      tail: outputTail(stderr.tail(), stdout.tail()),
      detail: failure === 'failed' ? (stderr.failureLine() ?? stdout.failureLine()) : null,
    } satisfies CommandOutcome
  })

  const releaseClaim = (id: string) =>
    Ref.update(running, current => {
      const next = new Set(current)
      next.delete(id)
      return next
    })

  const update = Effect.fn('HarnessMaintenance.update')(function* (id: string) {
    const settings = findHarnessInstance((yield* settingsStore.get).instances, id)
    const spec = settings && isHarnessKind(settings.driver) ? specs.get(settings.driver) : undefined
    if (!settings || !spec) return yield* new HarnessMaintenanceError({ code: 'not-detected' })
    const { checks, runtime } = revisionsFor(id)
    const requested = yield* inspect(spec, id, false, checks, settings)
    if (!requested) return yield* new HarnessMaintenanceError({ code: 'not-detected' })
    const command = requested.installation.update
    if (!command) return yield* new HarnessMaintenanceError({ code: 'not-updatable' })

    const isCurrent = Effect.map(
      settingsStore.get,
      actual =>
        revisionsFor(id).runtime === runtime && sameRuntime(settings, findHarnessInstance(actual.instances, id)),
    )
    const patchRow = (patch: Partial<HarnessInstanceMaintenanceRow>) =>
      Ref.update(rows, current => {
        const row = current.get(id)
        return row && revisionsFor(id).runtime === runtime ? new Map(current).set(id, { ...row, ...patch }) : current
      })
    const setUpdateState = (updateState: HarnessUpdateState) => patchRow({ updateState }).pipe(Effect.andThen(publish))
    const settled = yield* Ref.make(false)
    const startedAt = yield* Ref.make<string | null>(null)
    const finish = (status: HarnessUpdateState['status'], message: string, tail: string | null = null) =>
      Effect.gen(function* () {
        yield* Ref.set(settled, true)
        yield* setUpdateState(kindState(status, yield* Ref.get(startedAt), yield* isoNow, message, tail))
      }).pipe(Effect.uninterruptible)
    const progress = (message: string) =>
      Effect.flatMap(Ref.get(startedAt), started => setUpdateState(kindState('running', started, null, message)))

    const run = Effect.gen(function* () {
      yield* Ref.set(startedAt, yield* isoNow)
      yield* progress(UPDATE_MESSAGES.draining)
      yield* gate.exclusive(
        spec.kind,
        Effect.gen(function* () {
          yield* progress(UPDATE_MESSAGES.checking)
          if (!(yield* isCurrent)) return yield* finish('failed', UPDATE_MESSAGES.changed)
          const fresh = yield* inspect(spec, id, true, revisionsFor(id).checks, settings)
          if (
            !fresh?.installation.update ||
            !fresh.updater ||
            !sameInstallation(fresh.installation, requested.installation) ||
            fresh.updater !== requested.updater ||
            !(yield* isCurrent) ||
            installationPath(fresh.location.realPath, host.platform) !==
              installationPath(requested.location.realPath, host.platform)
          ) {
            return yield* finish('failed', UPDATE_MESSAGES.changed)
          }
          yield* patchRow({ advisory: fresh.advisory, checkedAt: yield* isoNow })
          if (fresh.advisory.status === 'current') return yield* finish('unchanged', UPDATE_MESSAGES.current)

          yield* progress(runningMessage(fresh.installation, spec))
          const outcome = yield* runCommand(fresh.installation.update, fresh.updater)
          // Electron refreshes detection, invalidates the connection catalog, and inspects
          // connections directly. It does not acquire this gate, so queued sessions see the new catalog.
          const refreshCatalog = options.onUpdated?.(id).pipe(Effect.ignore) ?? Effect.void
          if (outcome.failure) {
            if (outcome.failure !== 'unsafe' && outcome.failure !== 'spawn') {
              yield* invalidate(id)
              yield* refreshCatalog
            }
            const message = UPDATE_MESSAGES[outcome.failure]
            return yield* finish('failed', outcome.detail ? message + ' ' + outcome.detail : message, outcome.tail)
          }

          yield* progress(UPDATE_MESSAGES.verifying)
          yield* invalidate(id)
          const located = locate(spec, settings)
          // Detection can fall back to a different CLI or the bundled ACP server.
          // Verify the launcher that the installer was meant to update.
          const location =
            located &&
            !located.bundled &&
            installationPath(located.commandPath, host.platform) ===
              installationPath(fresh.location.commandPath, host.platform)
              ? located
              : null
          const after = location ? yield* probeVersion(spec, location) : null
          const before = fresh.advisory.currentVersion
          const latest = fresh.advisory.latestVersion ?? requested.advisory.latestVersion
          if (yield* isCurrent) {
            yield* patchRow({ advisory: deriveAdvisory(fresh.installation, after, latest), checkedAt: yield* isoNow })
          }
          yield* refreshCatalog

          if (!location) return yield* finish('failed', UPDATE_MESSAGES.missing, outcome.tail)
          if (after === null) return yield* finish('failed', UPDATE_MESSAGES.unverified, outcome.tail)
          if (latest !== null && compareVersions(after, latest) < 0) {
            return yield* finish('unchanged', UPDATE_MESSAGES.behind, outcome.tail)
          }
          if (latest !== null || before === null || compareVersions(after, before) > 0) {
            return yield* finish('succeeded', UPDATE_MESSAGES.succeeded, outcome.tail)
          }
          return yield* finish('unchanged', UPDATE_MESSAGES.unchanged, outcome.tail)
        }),
      )
    })

    const finishIfPending = (message: string) =>
      Effect.flatMap(Ref.get(settled), done => (done ? Effect.void : finish('failed', message)))
    const worker = lockFor(command.lockKey).pipe(
      Effect.flatMap(lock => lock.withPermits(1)(run)),
      Effect.catchDefect(() => finishIfPending(UPDATE_MESSAGES.failed)),
      Effect.interruptible,
      Effect.onInterrupt(() => finishIfPending(UPDATE_MESSAGES.stopped)),
      Effect.ensuring(releaseClaim(id)),
    )

    return yield* Effect.gen(function* () {
      if (!(yield* isCurrent)) return yield* new HarnessMaintenanceError({ code: 'update-failed' })
      const claimed = yield* Ref.modify(running, current =>
        current.has(id) ? [false, current] : [true, new Set(current).add(id)],
      )
      if (!claimed) return yield* new HarnessMaintenanceError({ code: 'busy' })

      const previous = (yield* Ref.get(rows)).get(id)
      const queued: HarnessInstanceMaintenanceRow = {
        instanceId: id,
        driver: spec.kind,
        displayName: settings.displayName ?? spec.displayName,
        advisory: requested.advisory,
        checkedAt: previous?.checkedAt ?? null,
        updateState: kindState('queued', null, null, UPDATE_MESSAGES.queued),
      }
      return yield* Effect.gen(function* () {
        const registered = yield* Ref.modify(rows, current =>
          revisionsFor(id).runtime === runtime ? [true, new Map(current).set(id, queued)] : [false, current],
        )
        if (!registered) return yield* new HarnessMaintenanceError({ code: 'update-failed' })
        yield* publish
        if (serviceScope.state._tag === 'Closed') return yield* new HarnessMaintenanceError({ code: 'update-failed' })
        yield* Effect.forkIn(worker, serviceScope, { startImmediately: true, uninterruptible: true })
        return queued
      }).pipe(
        Effect.onExit(exit => {
          if (Exit.isSuccess(exit)) return Effect.void
          return Ref.update(rows, current => {
            const row = current.get(id)
            if (!row || row.updateState !== queued.updateState) return current
            const next = new Map(current)
            // A concurrent check can replace the advisory while keeping this worker's queued state.
            if (row !== queued) next.set(id, { ...row, updateState: previous?.updateState ?? null })
            else if (previous) next.set(id, previous)
            else next.delete(id)
            return next
          }).pipe(Effect.andThen(releaseClaim(id)), Effect.andThen(publish))
        }),
      )
    }).pipe(Effect.uninterruptible)
  })

  // Automatic checks (ADR 0048 §3): at launch after a short delay, then every 4 hours, while the toggle is on.
  const automatic = yield* FiberHandle.make()
  const automaticLoop = Effect.sleep(options.automaticCheckDelay ?? AUTOMATIC_CHECK_DELAY).pipe(
    Effect.andThen(
      checkAll(false).pipe(
        Effect.catchCause(() => Effect.void),
        Effect.repeat(Schedule.spaced(AUTOMATIC_CHECK_INTERVAL)),
      ),
    ),
    Effect.asVoid,
  )
  const applyToggle = (enabled: boolean) =>
    enabled
      ? FiberHandle.run(automatic, automaticLoop, { onlyIfMissing: true }).pipe(Effect.asVoid)
      : FiberHandle.clear(automatic)
  // `view` asks the shell about encryption, and the shell attaches only after every layer is built.
  let observed: Readonly<Record<string, RuntimeSettings>> = (yield* settingsStore.get).instances
  yield* settingsStore.changes.pipe(
    Stream.runForEach(view =>
      Effect.gen(function* () {
        const ids = new Set([...Object.keys(observed), ...Object.keys(view.instances)])
        const changed = [...ids].filter(
          id => !sameRuntime(findHarnessInstance(observed, id), findHarnessInstance(view.instances, id)),
        )
        observed = view.instances
        if (changed.length > 0) yield* invalidateInstances(changed, true)
        yield* applyToggle(view.automaticUpdateChecks)
      }),
    ),
    Effect.forkScoped({ startImmediately: true }),
  )
  yield* applyToggle((yield* settingsStore.get).automaticUpdateChecks)

  return HarnessMaintenance.of({
    list: snapshot,
    check,
    invalidate,
    update,
  })
})

/** Requires CommandRunner, HarnessSettingsStore, HarnessMaintenanceEvents and HarnessInstallationGate. */
export const harnessMaintenanceLayer = (options: HarnessMaintenanceOptions = {}) =>
  Layer.effect(HarnessMaintenance, makeHarnessMaintenance(options))
