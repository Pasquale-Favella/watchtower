import { createHash, randomUUID } from 'node:crypto'
import { chmod, copyFile, lstat, mkdir, mkdtemp, readdir, realpath, rename, rm, statfs } from 'node:fs/promises'
import { isAbsolute, join, relative, sep } from 'node:path'

import * as Cause from 'effect/Cause'
import * as Clock from 'effect/Clock'
import * as Context from 'effect/Context'
import * as Effect from 'effect/Effect'
import * as Fiber from 'effect/Fiber'
import * as FileSystem from 'effect/FileSystem'
import * as Layer from 'effect/Layer'
import { ChildProcess, ChildProcessSpawner } from 'effect/process'
import * as Schema from 'effect/Schema'
import * as Stream from 'effect/Stream'

import { HarnessSettingsStore } from '@/core/ports/harness-settings.js'
import { HarnessSetupEvents } from '@/core/ports/harness-setup-events.js'
import { JsonRpcClient, spawnJsonRpcStdio } from '@/infrastructure/agent-harnesses/drivers/json-rpc.js'
import { HarnessSetupActivity, withRelease } from '@/infrastructure/agent-harnesses/harness-auth/activity.js'
import { writeFileAtomic } from '@/infrastructure/filesystem/atomic-write.js'
import { HarnessInstallRpcError, harnessInstallRpcMessages } from '@/shared/rpc/harness-install.js'
import {
  type HarnessInstallCancelInput,
  type HarnessInstallState,
  idleHarnessInstallState,
} from '@/shared/schemas/harness-install.js'

import {
  makeAntigravityLauncher,
  managedAntigravityDirectory,
  readManagedAntigravity,
  resolveAntigravityOverride,
  setupProcessEnvironment,
} from './launcher.js'
import { removeAntigravityProfile } from './profiles.js'
import {
  currentAntigravityTarget,
  encodeActiveRecord,
  encodeReleaseRecord,
  isOlderAntigravityRelease,
  manifestBase,
  maxRuntimeBytes,
  parseAntigravityRelease,
  type ReleaseTarget,
} from './release.js'

type Driver = HarnessInstallState['driver']
type InstallResult = Effect.Effect<HarnessInstallState, HarnessInstallRpcError>
type Verify = (executable: string, version: string, staging: string) => Effect.Effect<boolean, unknown>

export interface HarnessInstallOptions {
  readonly userData: string
  /** Runs the effect only if no Antigravity sessions exist and prevents admission until it finishes. */
  readonly withRuntimeIdle?: (
    effect: Effect.Effect<void, HarnessInstallRpcError>,
  ) => Effect.Effect<boolean, HarnessInstallRpcError>
  readonly onChanged?: Effect.Effect<void>
  readonly fetch?: typeof fetch
  readonly target?: ReleaseTarget | null
  readonly verify?: Verify
  readonly freeBytes?: (directory: string) => Promise<bigint>
}

export class HarnessInstallService extends Context.Service<
  HarnessInstallService,
  {
    readonly state: (driver: Driver) => InstallResult
    readonly start: (driver: Driver) => InstallResult
    readonly cancel: (input: HarnessInstallCancelInput) => InstallResult
    readonly remove: (driver: Driver) => InstallResult
    readonly check: () => Effect.Effect<void, HarnessInstallRpcError>
  }
>()('watchtower/infrastructure/HarnessInstallService') {}

/** The automatic manifest check (ADR 0049). */
export const MANIFEST_CHECK_INTERVAL = '4 hours'

const installError = (code: HarnessInstallRpcError['code']) =>
  new HarnessInstallRpcError({ code, message: harnessInstallRpcMessages[code] })
const manifestFailed = () => installError('manifest-failed')
const downloadFailed = () => installError('download-failed')
const verificationFailed = () => installError('verification-failed')
const removeFailed = () => installError('remove-failed')
const removalBusy = () =>
  new HarnessInstallRpcError({
    code: 'busy',
    message: 'Close Antigravity sessions and finish sign-in before removing the managed runtime.',
  })

const handshake = Schema.Struct({
  protocolVersion: Schema.Literals([1, 2]),
  agentInfo: Schema.Struct({ name: Schema.Literal('Antigravity ACP Server'), version: Schema.String }),
  agentCapabilities: Schema.Struct({
    loadSession: Schema.Literal(true),
    sessionCapabilities: Schema.Struct({ resume: Schema.Record(Schema.String, Schema.Unknown) }),
    auth: Schema.Struct({ logout: Schema.Union([Schema.Literal(true), Schema.Record(Schema.String, Schema.Unknown)]) }),
  }),
  authMethods: Schema.Array(Schema.Struct({ id: Schema.String })),
})
const decodeUnknownOptionHandshake = Schema.decodeUnknownOption(handshake)

const verifyRuntime = Effect.fn('AntigravityInstall.verifyRuntime')(function* (
  executable: string,
  version: string,
  staging: string,
) {
  const launch = yield* makeAntigravityLauncher({ userData: staging })({
    instanceId: 'verification',
    instance: { driver: 'antigravity', config: { binaryPath: executable } },
    environment: {},
    secrets: {},
  })
  const temp = launch.prepareSession ? yield* launch.prepareSession : {}
  const transport = yield* spawnJsonRpcStdio(executable, launch.args, {
    cwd: staging,
    extendEnv: false,
    env: { ...setupProcessEnvironment(launch), ...temp },
  })
  const rpc = yield* JsonRpcClient.make(transport)
  const result = decodeUnknownOptionHandshake(
    yield* rpc.request('initialize', {
      protocolVersion: 1,
      clientCapabilities: {},
    }),
  )
  return (
    result._tag === 'Some' &&
    result.value.agentInfo.version === version &&
    result.value.authMethods.some(method => method.id === 'oauth-personal')
  )
})

function inside(root: string, candidate: string): boolean {
  const path = relative(root, candidate)
  return !isAbsolute(path) && path !== '..' && !path.startsWith('..' + sep)
}

async function overrideUsesManagedRoot(root: string, candidate: string): Promise<boolean> {
  if (inside(root, candidate)) return true
  const resolved = await realpath(candidate).catch(() => undefined)
  return resolved !== undefined && inside(await realpath(root).catch(() => root), resolved)
}

function checkedBody(response: Response, limit: number, error: () => HarnessInstallRpcError) {
  const rawLength = response.headers.get('content-length')
  const total = rawLength === null ? null : Number(rawLength)
  if (
    !response.ok ||
    response.redirected ||
    !response.body ||
    (total !== null && (!/^\d+$/.test(rawLength ?? '') || !Number.isSafeInteger(total) || total <= 0 || total > limit))
  ) {
    return Effect.promise(() => response.body?.cancel().catch(() => undefined) ?? Promise.resolve()).pipe(
      Effect.andThen(Effect.fail(error())),
    )
  }
  const body = response.body
  return Effect.succeed({ total, stream: Stream.fromReadableStream({ evaluate: () => body, onError: error }) })
}

const extractSingleExecutable = Effect.fn('AntigravityInstall.extract')(function* (
  archive: string,
  executable: string,
  name: string,
) {
  const fs = yield* FileSystem.FileSystem
  const spawner = yield* ChildProcessSpawner.ChildProcessSpawner
  const tar = (args: string[]) => spawner.spawn(ChildProcess.make('tar', args, { stdout: 'pipe', stderr: 'pipe' }))
  const list = (flag: string) =>
    Effect.gen(function* () {
      const handle = yield* tar([flag, archive])
      yield* Effect.forkScoped(Stream.runDrain(handle.stderr).pipe(Effect.ignore))
      const bytes = yield* handle.stdout.pipe(
        Stream.flatMap((chunk: Uint8Array) => Stream.fromIterable(chunk)),
        Stream.take(4097),
        Stream.runCollect,
      )
      if (bytes.length > 4096 || Number(yield* handle.exitCode) !== 0) return yield* verificationFailed()
      return Buffer.from(bytes).toString().trim()
    }).pipe(Effect.scoped)
  if ((yield* list('-tzf')) !== name || !/^-[^\r\n]*$/.test(yield* list('-tvzf'))) return yield* verificationFailed()
  const handle = yield* tar(['-xOzf', archive, name])
  yield* Effect.forkScoped(Stream.runDrain(handle.stderr).pipe(Effect.ignore))
  let bytes = 0
  yield* handle.stdout.pipe(
    Stream.tap(chunk => {
      bytes += chunk.byteLength
      return bytes > maxRuntimeBytes ? Effect.fail(verificationFailed()) : Effect.void
    }),
    Stream.run(fs.sink(executable, { flag: 'wx', mode: 0o700 })),
  )
  if (!bytes || Number(yield* handle.exitCode) !== 0) return yield* verificationFailed()
  return bytes
}, Effect.scoped)

export function harnessInstallServiceLayer(options: HarnessInstallOptions) {
  return Layer.effect(
    HarnessInstallService,
    Effect.gen(function* () {
      const store = yield* HarnessSettingsStore
      const events = yield* HarnessSetupEvents
      const activity = yield* HarnessSetupActivity
      const fs = yield* FileSystem.FileSystem
      const spawner = yield* ChildProcessSpawner.ChildProcessSpawner
      const scope = yield* Effect.scope
      const target = options.target === undefined ? currentAntigravityTarget() : options.target
      const fetchRelease = options.fetch ?? globalThis.fetch
      const withRuntimeIdle: NonNullable<HarnessInstallOptions['withRuntimeIdle']> =
        options.withRuntimeIdle ?? (effect => effect.pipe(Effect.as(true)))
      const root = managedAntigravityDirectory(options.userData)
      const versions = join(root, 'versions')
      const activeFile = join(root, 'active.json')
      const idle = idleHarnessInstallState('antigravity')
      const installed = () =>
        Effect.promise(() => readManagedAntigravity(options.userData, target?.executable).catch(() => undefined))
      let state: HarnessInstallState = { ...idle, canInstall: Boolean(target) }
      type Operation = { readonly id: string; fiber?: Fiber.Fiber<void>; committed?: boolean }
      let operation: Operation | undefined
      let removing = false
      let checking = false
      let revision = 0

      const publish = Effect.fn('HarnessInstall.publish')(function* (patch: Partial<HarnessInstallState>) {
        state = { ...state, ...patch }
        yield* events.publishInstall(state)
        return state
      })
      const getRelease = Effect.fn('HarnessInstall.manifest')(
        function* () {
          if (!target) return yield* installError('not-installable')
          const response = yield* Effect.tryPromise({
            try: signal => fetchRelease(`${manifestBase}/${target.manifest}`, { signal, redirect: 'error' }),
            catch: manifestFailed,
          })
          const { stream } = yield* checkedBody(response, 8192, manifestFailed)
          const bytes = yield* stream.pipe(
            Stream.flatMap((chunk: Uint8Array) => Stream.fromIterable(chunk)),
            Stream.take(8193),
            Stream.runCollect,
          )
          if (bytes.length > 8192) return yield* manifestFailed()
          const value = yield* Effect.try({
            try: () => JSON.parse(Buffer.from(bytes).toString()) as unknown,
            catch: manifestFailed,
          })
          const release = parseAntigravityRelease(value, target)
          if (!release) return yield* manifestFailed()
          return release
        },
        Effect.timeoutOrElse({ duration: '30 seconds', orElse: () => Effect.fail(manifestFailed()) }),
      )

      const check = Effect.fn('HarnessInstall.check')(function* () {
        if (!target || checking || operation || removing) return
        checking = true
        const checkedRevision = revision
        yield* Effect.gen(function* () {
          const release = yield* getRelease()
          const current = yield* installed()
          if (checkedRevision !== revision) return
          const offered =
            current && isOlderAntigravityRelease(release.version, current.version) ? current.version : release.version
          yield* publish({
            version: offered,
            installedVersion: current?.version ?? null,
            canRemove: Boolean(current),
          })
        }).pipe(
          Effect.ensuring(
            Effect.sync(() => {
              checking = false
            }),
          ),
        )
      })

      const managedOverride = Effect.fn('HarnessInstall.managedOverride')(function* () {
        const instances = yield* store.instances
        for (const { instance, instanceId } of instances) {
          const path = instance.config?.binaryPath
          if (!path) continue
          const overrides = /[\\/]/.test(path)
            ? {}
            : yield* store.resolvedEnvironment(instanceId).pipe(Effect.mapError(removeFailed))
          const candidate = resolveAntigravityOverride(path, { ...process.env, ...overrides })
          if (candidate && (yield* Effect.promise(() => overrideUsesManagedRoot(root, candidate)))) return true
        }
        return false
      })

      const prune = Effect.fn('HarnessInstall.prune')(function* (keep: readonly (string | undefined)[]) {
        const release = activity.acquireMaintenance()
        if (!release) return
        yield* withRelease(
          release,
          withRuntimeIdle(
            Effect.gen(function* () {
              if (yield* managedOverride()) return
              yield* Effect.tryPromise({
                try: async () => {
                  for (const entry of await readdir(versions)) {
                    if (/^[a-f0-9]{64}$/.test(entry) && !keep.includes(entry)) {
                      await rm(join(versions, entry), { recursive: true, force: true })
                    }
                  }
                },
                catch: removeFailed,
              })
            }),
          ),
        ).pipe(Effect.ignore)
      })

      const install = Effect.fn('HarnessInstall.install')(function* (running: Operation) {
        if (!target) return yield* installError('not-installable')
        const previous = yield* installed()
        const release = yield* getRelease()
        if (previous && isOlderAntigravityRelease(release.version, previous.version)) {
          yield* publish({ version: previous.version })
          return
        }
        const releaseId = createHash('sha256').update(release.version).update(release.sha512).digest('hex')
        yield* publish({ version: release.version })

        const staging = yield* Effect.acquireRelease(
          Effect.tryPromise({
            try: async () => {
              for (const directory of [root, versions]) {
                await mkdir(directory, { recursive: true, mode: 0o700 })
                if (!(await lstat(directory)).isDirectory()) throw new Error('Invalid runtime directory.')
              }
              const free =
                options.freeBytes ??
                (async path => {
                  const info = await statfs(path, { bigint: true })
                  return info.bavail * info.bsize
                })
              if ((await free(versions)) < BigInt(2 * maxRuntimeBytes + 256 * 1024 * 1024))
                throw new Error('Insufficient disk space.')
              return mkdtemp(join(versions, '.install-'))
            },
            catch: downloadFailed,
          }),
          path => Effect.promise(() => rm(path, { force: true, recursive: true }).catch(() => undefined)),
        )
        const archive = join(staging, 'download')
        const runtime = join(staging, 'release')
        const executable = join(runtime, target.executable)
        const sha = createHash('sha512')
        let downloadedBytes = 0
        let lastProgress = yield* Clock.currentTimeMillis
        yield* Effect.gen(function* () {
          const response = yield* Effect.tryPromise({
            try: signal => fetchRelease(release.url, { signal, redirect: 'error' }),
            catch: downloadFailed,
          })
          const { stream, total } = yield* checkedBody(response, maxRuntimeBytes, downloadFailed)
          yield* publish({ totalBytes: total })
          yield* stream.pipe(
            Stream.tap(chunk =>
              Effect.gen(function* () {
                downloadedBytes += chunk.byteLength
                if (downloadedBytes > maxRuntimeBytes || (total !== null && downloadedBytes > total))
                  return yield* downloadFailed()
                sha.update(chunk)
                const now = yield* Clock.currentTimeMillis
                if (now - lastProgress >= 250) {
                  lastProgress = now
                  yield* publish({ downloadedBytes })
                }
              }),
            ),
            Stream.run(fs.sink(archive, { flag: 'wx', mode: 0o600 })),
            Effect.mapError(downloadFailed),
          )
          if (!downloadedBytes || (total !== null && downloadedBytes !== total)) return yield* downloadFailed()
        }).pipe(Effect.timeoutOrElse({ duration: '45 minutes', orElse: () => Effect.fail(downloadFailed()) }))
        if (sha.digest('hex') !== release.sha512) return yield* verificationFailed()

        yield* publish({ phase: 'extracting', downloadedBytes, message: 'Extracting the verified runtime.' })
        yield* Effect.tryPromise({ try: () => mkdir(runtime, { mode: 0o700 }), catch: verificationFailed })
        const bytes = target.archive
          ? yield* extractSingleExecutable(archive, executable, target.executable).pipe(
              Effect.provideService(FileSystem.FileSystem, fs),
              Effect.provideService(ChildProcessSpawner.ChildProcessSpawner, spawner),
              Effect.mapError(verificationFailed),
              Effect.timeoutOrElse({ duration: '90 seconds', orElse: () => Effect.fail(verificationFailed()) }),
            )
          : yield* Effect.tryPromise({ try: () => copyFile(archive, executable), catch: verificationFailed }).pipe(
              Effect.as(downloadedBytes),
            )
        if (target.archive) yield* Effect.tryPromise({ try: () => chmod(executable, 0o700), catch: verificationFailed })
        yield* publish({ phase: 'verifying', message: 'Checking the downloaded runtime.' })
        const verify: Verify =
          options.verify ??
          ((exe, version, cwd) =>
            verifyRuntime(exe, version, cwd).pipe(
              Effect.scoped,
              Effect.provideService(ChildProcessSpawner.ChildProcessSpawner, spawner),
            ))
        const verified = yield* verify(executable, release.version, staging).pipe(
          Effect.timeoutOrElse({ duration: '90 seconds', orElse: () => Effect.fail(verificationFailed()) }),
          Effect.mapError(verificationFailed),
        )
        if (!verified) return yield* verificationFailed()
        // Commit point. Never interrupt between moving the verified tree and replacing the active record.
        const writeRecord = (file: string, contents: string) =>
          writeFileAtomic(file, contents, { mode: 0o600 }).pipe(
            Effect.provideService(FileSystem.FileSystem, fs),
            Effect.mapError(verificationFailed),
          )
        yield* Effect.gen(function* () {
          yield* writeRecord(join(runtime, 'release.json'), encodeReleaseRecord({ version: release.version, bytes }))
          const publishedId = yield* Effect.tryPromise({
            try: async () => {
              const destination = join(versions, releaseId)
              const existing = await lstat(destination).catch(error => {
                if ((error as NodeJS.ErrnoException).code === 'ENOENT') return undefined
                throw error
              })
              const publishedId = existing
                ? createHash('sha256').update(releaseId).update(staging).digest('hex')
                : releaseId
              await rename(runtime, join(versions, publishedId))
              return publishedId
            },
            catch: verificationFailed,
          })
          yield* writeRecord(activeFile, encodeActiveRecord({ releaseId: publishedId }))
        }).pipe(
          Effect.tap(() =>
            Effect.sync(() => {
              running.committed = true
            }),
          ),
          Effect.uninterruptible,
        )
        const current = yield* installed()
        yield* prune([current?.releaseId, previous?.releaseId])
      }, Effect.scoped)

      const service = HarnessInstallService.of({
        state: Effect.fn('HarnessInstall.state')(function* (driver) {
          if (driver !== 'antigravity') return idleHarnessInstallState(driver)
          if (operation || removing) return state
          const current = yield* installed()
          if (operation || removing) return state
          return { ...state, installedVersion: current?.version ?? null, canRemove: Boolean(current) }
        }),
        start: Effect.fn('HarnessInstall.start')(function* (driver) {
          if (driver !== 'antigravity' || !target) return yield* installError('not-installable')
          if (operation || removing) return yield* installError('busy')
          const id = randomUUID()
          const running: Operation = { id }
          operation = running
          revision++
          const initial = yield* publish({
            operationId: id,
            phase: 'downloading',
            canInstall: false,
            canRemove: false,
            downloadedBytes: 0,
            totalBytes: null,
            message: 'Downloading Antigravity.',
          })
          running.fiber = yield* install(running).pipe(
            Effect.onExit(exit =>
              Effect.gen(function* () {
                const current = yield* installed()
                operation = undefined
                const availability = {
                  canInstall: true,
                  canRemove: Boolean(current),
                  installedVersion: current?.version ?? null,
                }
                if (exit._tag === 'Success' || running.committed) {
                  yield* publish({ ...availability, phase: 'succeeded', message: 'Antigravity is ready.' })
                  yield* options.onChanged ?? Effect.void
                } else if (Cause.hasInterruptsOnly(exit.cause)) {
                  yield* publish({ ...availability, phase: 'cancelled', message: 'Install cancelled.' })
                } else {
                  const failure = Cause.findErrorOption(exit.cause)
                  const message = failure._tag === 'Some' ? failure.value.message : verificationFailed().message
                  yield* publish({ ...availability, phase: 'failed', message })
                }
              }),
            ),
            Effect.ignore,
            Effect.forkIn(scope, { uninterruptible: false }),
          )
          return initial
        }, Effect.uninterruptible),
        cancel: Effect.fn('HarnessInstall.cancel')(function* ({ driver, operationId }) {
          if (driver !== 'antigravity' || operation?.id !== operationId || !operation.fiber)
            return yield* installError('unknown-operation')
          yield* Fiber.interrupt(operation.fiber)
          return state
        }),
        remove: Effect.fn('HarnessInstall.remove')(function* (driver) {
          if (driver !== 'antigravity') return yield* installError('not-installable')
          if (operation || removing) return yield* installError('busy')
          const release = activity.acquireMaintenance()
          if (!release) return yield* removalBusy()
          removing = true
          revision++
          return yield* withRelease(
            release,
            Effect.gen(function* () {
              const removed = yield* withRuntimeIdle(
                Effect.gen(function* () {
                  if (yield* managedOverride())
                    return yield* new HarnessInstallRpcError({
                      code: 'remove-failed',
                      message: 'Change the custom binary path before removing the managed runtime.',
                    })
                  yield* Effect.tryPromise({
                    try: () => rm(root, { recursive: true, force: true }),
                    catch: removeFailed,
                  })
                }),
              )
              if (!removed) return yield* removalBusy()
              const result = yield* publish({ ...idle, version: state.version, canInstall: Boolean(target) })
              yield* options.onChanged ?? Effect.void
              return result
            }).pipe(
              Effect.ensuring(
                Effect.sync(() => {
                  removing = false
                }),
              ),
            ),
          )
        }, Effect.uninterruptible),
        check,
      })
      // Only an install someone uses is worth a network request: an enabled instance or a managed runtime.
      const checkWanted = Effect.gen(function* () {
        if (!(yield* store.get).automaticUpdateChecks) return false
        if ((yield* store.instances).some(entry => entry.driver === 'antigravity' && entry.enabled)) return true
        return (yield* installed()) !== undefined
      })
      yield* Effect.gen(function* () {
        if (yield* checkWanted) yield* check().pipe(Effect.ignore)
        yield* Effect.sleep(MANIFEST_CHECK_INTERVAL)
      }).pipe(Effect.forever, Effect.forkScoped)
      // A removed or reset instance leaves no sign-in or history behind.
      if (store.removals)
        yield* store.removals.pipe(
          Stream.filter(removal => removal.instance?.driver === 'antigravity'),
          Stream.runForEach(removal =>
            removeAntigravityProfile(options.userData, removal.instanceId).pipe(
              Effect.provideService(HarnessSetupActivity, activity),
              Effect.catchCause(cause =>
                Effect.logWarning('Could not delete a removed Antigravity profile', Cause.pretty(cause)),
              ),
            ),
          ),
          Effect.forkScoped({ startImmediately: true }),
        )
      return service
    }),
  )
}
