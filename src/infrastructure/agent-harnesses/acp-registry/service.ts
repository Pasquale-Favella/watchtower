import { createHash, randomUUID } from 'node:crypto'
import { homedir } from 'node:os'

import * as Clock from 'effect/Clock'
import * as Context from 'effect/Context'
import * as Effect from 'effect/Effect'
import * as FileSystem from 'effect/FileSystem'
import * as FetchHttpClient from 'effect/http/FetchHttpClient'
import * as HttpClient from 'effect/http/HttpClient'
import * as HttpClientRequest from 'effect/http/HttpClientRequest'
import * as HttpClientResponse from 'effect/http/HttpClientResponse'
import * as Layer from 'effect/Layer'
import * as Option from 'effect/Option'
import * as Path from 'effect/Path'
import type * as PlatformError from 'effect/PlatformError'
import * as Ref from 'effect/Ref'
import * as Schema from 'effect/Schema'
import * as Semaphore from 'effect/Semaphore'
import * as Stream from 'effect/Stream'

import {
  type HarnessLaunch,
  type HarnessLauncherInput,
  HarnessLaunchUnavailable,
} from '@/core/ports/harness-launchers.js'
import { HarnessSettingsStore } from '@/core/ports/harness-settings.js'
import { CommandRunner } from '@/core/ports/process.js'
import { executablePathEnv, which } from '@/infrastructure/process/executable.js'
import {
  ACP_REGISTRY_LIMITS,
  type AcpRegistryDistribution,
  type AcpRegistryPreparedAgent,
  type AcpRegistryPrepareInput,
  type AcpRegistrySearchInput,
  type AcpRegistrySearchResult,
  type AcpRegistryUninstallInput,
  type AcpRegistryUninstallResult,
} from '@/shared/schemas/acp-registry.js'
import type { AcpDistributionPreference } from '@/shared/schemas/harness-driver-config.js'

import { AcpRegistryError, type AcpRegistryErrorReason } from './errors.js'
import {
  acpArchiveKind,
  acpPlatformTarget,
  type AcpRegistryIndex,
  type AcpRegistryIndexAgent,
  type AcpSelectedDistribution,
  decodeAcpRegistryIndex,
  isRegularArchiveListing,
  isSafeArchiveListing,
  parsePackageSpec,
  safeRelativeSegments,
  searchAcpRegistry,
  selectAcpDistribution,
} from './registry-index.js'

export const ACP_REGISTRY_INDEX_URL = 'https://cdn.agentclientprotocol.com/registry/v1/latest/registry.json'

/** Operational limits of the ACP Registry service (ADR 0049). */
export const ACP_REGISTRY_SERVICE_LIMITS = {
  defaultSearchLimit: 50,
  indexTimeoutMs: 30_000,
  /** Largest agent archive accepted; the download is cut off past it. */
  maxArchiveBytes: 512 * 1024 * 1024,
  archiveTimeoutMs: 20 * 60_000,
  /** Archive listings longer than this are rejected rather than half-checked. */
  maxArchiveListingBytes: 64 * 1024 * 1024,
  extractTimeoutMs: 10 * 60_000,
  packageInstallTimeoutMs: 20 * 60_000,
  maxPackageManifestBytes: 1024 * 1024,
  /** Redirects followed per request; every hop must stay on https. */
  maxRedirects: 5,
  lockAttempts: 300,
  lockRetryMs: 100,
  /** The holder touches its lock this often, so a live install never looks stale. */
  lockRefreshMs: 30_000,
  /** Above the archive download and extract timeouts together: only a lock its holder abandoned gets this old. */
  lockStaleMs: 35 * 60_000,
  /** After a prepare, uninstall leaves the agent alone this long so the wizard can save the instance. */
  preparedReservationMs: 30_000,
} as const

/** Fixed, user-facing launch failures (no paths, no subprocess output). */
export const ACP_LAUNCH_MESSAGES = {
  wrongDriver: 'This provider is not an ACP agent.',
  notConfigured: 'Choose a registry agent or a local command for this ACP provider.',
  notPrepared: 'This ACP agent is not installed yet. Install it from the Providers page.',
  commandMissing: 'The configured ACP command was not found.',
  runnerMissing: 'The runtime this ACP agent needs is no longer available. Install the agent again.',
  unsupportedWrapper:
    'This ACP agent ships a Windows .cmd or .bat wrapper, which cannot run without a shell. Choose another distribution.',
  windowsWrapper:
    'ACP agents start without a shell, so Windows .cmd and .bat wrappers cannot run. Set the command to node.exe and pass the script path as the first argument.',
} as const

export interface AcpRegistryOptions {
  /** Electron userData. The index cache lives in caches/acp-registry, agents in tools/<agentId>. */
  readonly userDataDir: string
  readonly registryUrl?: string
  readonly platform?: NodeJS.Platform
  readonly arch?: string
  /** PATH lookup of a bare command name. Defaults to the host PATH. */
  readonly resolveCommand?: (command: string) => string | null
}

export interface AcpRegistryService {
  readonly search: (input: AcpRegistrySearchInput) => Effect.Effect<AcpRegistrySearchResult, AcpRegistryError>
  readonly prepare: (input: AcpRegistryPrepareInput) => Effect.Effect<AcpRegistryPreparedAgent, AcpRegistryError>
  readonly uninstall: (input: AcpRegistryUninstallInput) => Effect.Effect<AcpRegistryUninstallResult, AcpRegistryError>
  /** Launch of an `acp-registry` Harness Instance. Never downloads: an agent that is not prepared is unavailable. */
  readonly launch: (input: HarnessLauncherInput) => Effect.Effect<HarnessLaunch, HarnessLaunchUnavailable>
}

/** ACP Registry search, agent preparation, removal and launch resolution (ADR 0049). Main only. */
export class AcpRegistry extends Context.Service<AcpRegistry, AcpRegistryService>()(
  'watchtower/infrastructure/AcpRegistry',
) {}

/** What a prepare recorded: everything launch needs without the network. */
const receiptSchema = Schema.Struct({
  agentId: Schema.String,
  version: Schema.String,
  distribution: Schema.Literals(['binary', 'npx', 'uvx']),
  command: Schema.String,
  /** Full launch arguments (npx: the package script first). */
  args: Schema.Array(Schema.String),
  /** The registry's own arguments, used when the instance overrides the command. */
  agentArgs: Schema.Array(Schema.String),
  env: Schema.Record(Schema.String, Schema.String),
  /** The installed file that must still exist inside the agent's tools directory. */
  installedPath: Schema.String,
})
type Receipt = typeof receiptSchema.Type
const decodeReceipt = Schema.decodeUnknownOption(Schema.fromJsonString(receiptSchema))
const encodeReceipt = Schema.encodeSync(Schema.fromJsonString(receiptSchema))

const npmManifestSchema = Schema.Struct({
  name: Schema.String,
  version: Schema.String,
  bin: Schema.Union([Schema.String, Schema.Record(Schema.String, Schema.String)]),
})
const decodeNpmManifest = Schema.decodeUnknownOption(Schema.fromJsonString(npmManifestSchema))

const DISTRIBUTION_ORDER: readonly AcpRegistryDistribution[] = ['binary', 'npx', 'uvx']
const COMMAND_NAME = /^[A-Za-z0-9][A-Za-z0-9._-]*$/
const WINDOWS_WRAPPER = /[.](?:cmd|bat)$/i

const fail = (reason: AcpRegistryErrorReason, detail: string) => new AcpRegistryError({ reason, detail })
const unavailable = (reason: HarnessLaunchUnavailable['reason'], message: string) =>
  new HarnessLaunchUnavailable({ reason, message })
const isAlreadyExists = (error: PlatformError.PlatformError) => error.reason._tag === 'AlreadyExists'
/** Keeps typed service errors and turns every other failure into `reason` with a fixed detail. */
const orFail =
  (reason: AcpRegistryErrorReason, detail: string) =>
  <A, E, R>(effect: Effect.Effect<A, E, R>): Effect.Effect<A, AcpRegistryError, R> =>
    Effect.mapError(effect, error => (error instanceof AcpRegistryError ? error : fail(reason, detail)))

export const makeAcpRegistry = Effect.fn('AcpRegistry.make')(function* (options: AcpRegistryOptions) {
  const fs = yield* FileSystem.FileSystem
  const path = yield* Path.Path
  const http = yield* HttpClient.HttpClient
  const runner = yield* CommandRunner
  const settings = yield* HarnessSettingsStore
  const platform = options.platform ?? process.platform
  const target = acpPlatformTarget(platform, options.arch ?? process.arch)
  const resolveCommand = options.resolveCommand ?? ((command: string) => which(command, executablePathEnv()))
  const registryUrl = options.registryUrl ?? ACP_REGISTRY_INDEX_URL
  const limits = ACP_REGISTRY_SERVICE_LIMITS
  const cacheDir = path.join(options.userDataDir, 'caches', 'acp-registry')
  const cacheFile = path.join(cacheDir, 'registry.json')
  const toolsDir = path.join(options.userDataDir, 'tools')
  const agentDir = (agentId: string) => path.join(toolsDir, agentId)
  const receiptFile = (agentId: string, distribution: AcpRegistryDistribution) =>
    path.join(agentDir(agentId), 'receipt-' + distribution + '.json')

  const indexRef = yield* Ref.make<{ readonly index: AcpRegistryIndex; readonly fetchedAt?: number } | undefined>(
    undefined,
  )
  const indexLock = yield* Semaphore.make(1)
  const agentLocks = new Map<string, Semaphore.Semaphore>()
  const agentLock = (agentId: string) => {
    const existing = agentLocks.get(agentId)
    if (existing) return existing
    const created = Semaphore.makeUnsafe(1)
    agentLocks.set(agentId, created)
    return created
  }
  /** Runs `effect` holding the agent's lock, or fails `busy` when another operation on it is running. */
  const exclusive = <A, R>(agentId: string, effect: Effect.Effect<A, AcpRegistryError, R>) =>
    agentLock(agentId)
      .withPermitsIfAvailable(1)(effect)
      .pipe(
        Effect.flatMap(
          Option.match({
            onNone: () => Effect.fail(fail('busy', 'another operation on this agent is running')),
            onSome: Effect.succeed,
          }),
        ),
      )
  const reservations = yield* Ref.make<ReadonlyMap<string, number>>(new Map())

  const exists = (file: string) => fs.exists(file).pipe(Effect.orElseSucceed(() => false))
  const runnerAvailable = (kind: 'npx' | 'uvx') => resolveCommand(kind === 'npx' ? 'npm' : 'uv') !== null

  const writeAtomic = (file: string, text: string) => {
    const temporary = file + '.' + randomUUID() + '.tmp'
    return fs
      .makeDirectory(path.dirname(file), { recursive: true })
      .pipe(
        Effect.andThen(fs.writeFileString(temporary, text)),
        Effect.andThen(fs.rename(temporary, file)),
        Effect.ensuring(fs.remove(temporary, { force: true }).pipe(Effect.ignore)),
      )
  }

  // ── Network ──────────────────────────────────────────────────────────────

  /** GET that follows redirects itself, so every hop is checked to be https (fetch would follow to http). */
  const httpsGet = (url: string, failure: AcpRegistryError, options: { readonly acceptJson?: boolean } = {}) =>
    Effect.gen(function* () {
      let current = url
      for (let hop = 0; hop <= limits.maxRedirects; hop += 1) {
        const parsed = URL.parse(current)
        if (parsed?.protocol !== 'https:' || parsed.username !== '' || parsed.password !== '') return yield* failure
        const response = yield* http
          .execute(HttpClientRequest.get(parsed.href, options.acceptJson ? { acceptJson: true } : {}))
          .pipe(Effect.provideService(FetchHttpClient.RequestInit, { redirect: 'manual' }))
        if (response.status < 300 || response.status >= 400) return yield* HttpClientResponse.filterStatusOk(response)
        const location = response.headers['location']
        if (!location) return yield* failure
        current = URL.parse(location, parsed.href)?.href ?? ''
      }
      return yield* failure
    })

  // ── Index ────────────────────────────────────────────────────────────────

  const collectCapped = <E>(stream: Stream.Stream<Uint8Array, E>, maxBytes: number) =>
    Effect.suspend(() => {
      const chunks: Uint8Array[] = []
      let size = 0
      return Stream.runForEach(stream, chunk => {
        size += chunk.byteLength
        if (size > maxBytes) return Effect.fail(fail('invalid-index', 'index exceeds the size cap'))
        chunks.push(chunk)
        return Effect.void
      }).pipe(Effect.map(() => Buffer.concat(chunks)))
    })

  const decodeIndexText = (text: string) =>
    Effect.gen(function* () {
      const index = decodeAcpRegistryIndex(text)
      if (!index) return yield* fail('invalid-index', 'index is not a registry document')
      if (index.discarded > 0)
        yield* Effect.logWarning('Skipped invalid ACP Registry entries', { count: index.discarded })
      return index
    })

  const fetchIndex = Effect.gen(function* () {
    if (!registryUrl.startsWith('https://')) return yield* fail('fetch-failed', 'index URL is not https')
    const body = yield* httpsGet(registryUrl, fail('fetch-failed', 'index request failed'), { acceptJson: true }).pipe(
      Effect.flatMap(response => collectCapped(response.stream, ACP_REGISTRY_LIMITS.maxIndexBytes)),
      orFail('fetch-failed', 'index request failed'),
      Effect.timeoutOrElse({
        duration: limits.indexTimeoutMs,
        orElse: () => Effect.fail(fail('fetch-failed', 'index request timed out')),
      }),
    )
    const text = yield* Effect.try({
      try: () => new TextDecoder('utf-8', { fatal: true }).decode(body),
      catch: () => fail('invalid-index', 'index is not UTF-8'),
    })
    const index = yield* decodeIndexText(text)
    yield* writeAtomic(cacheFile, text).pipe(
      Effect.catch(() => Effect.logWarning('Could not cache the ACP Registry index')),
    )
    return index
  })

  const readCachedIndex = fs.readFileString(cacheFile).pipe(Effect.flatMap(decodeIndexText), Effect.option)

  /** Fetches the index; on a network or decode failure falls back to the disk cache, then to the failure. */
  const refreshIndex = indexLock.withPermits(1)(
    Effect.gen(function* () {
      const fetched = yield* Effect.result(fetchIndex)
      if (fetched._tag === 'Success') {
        yield* Ref.set(indexRef, { index: fetched.success, fetchedAt: yield* Clock.currentTimeMillis })
        return fetched.success
      }
      const cached = yield* readCachedIndex
      if (Option.isNone(cached)) return yield* fetched.failure
      // A disk copy is never treated as fresh, so the next search tries the network again.
      yield* Ref.set(indexRef, { index: cached.value })
      return cached.value
    }),
  )

  const recentIndex = Effect.gen(function* () {
    const current = yield* Ref.get(indexRef)
    const now = yield* Clock.currentTimeMillis
    const fetchedAt = current?.fetchedAt
    if (current && fetchedAt !== undefined && now >= fetchedAt && now - fetchedAt < ACP_REGISTRY_LIMITS.cacheTtlMs)
      return current.index
    return yield* refreshIndex
  })

  /** The last index known without the network: memory, then disk. */
  const offlineIndex = Effect.gen(function* () {
    const current = yield* Ref.get(indexRef)
    if (current) return Option.some(current.index)
    return yield* readCachedIndex
  })

  const search = Effect.fn('AcpRegistry.search')(function* (input: AcpRegistrySearchInput) {
    const index = yield* recentIndex
    const available = new Map<'npx' | 'uvx', boolean>()
    const isAvailable = (kind: 'npx' | 'uvx') => {
      const known = available.get(kind)
      if (known !== undefined) return known
      const found = runnerAvailable(kind)
      available.set(kind, found)
      return found
    }
    const limit = input.limit ?? limits.defaultSearchLimit
    return { agents: searchAcpRegistry(index, input.query, limit, target, isAvailable) }
  })

  // ── Install helpers ──────────────────────────────────────────────────────

  /** Real path of `file`, refused when it resolves outside `root`. Optionally marks it executable afterwards
   *  (chmod follows links, so only after the containment check). */
  const containedFile = (root: string, file: string, options: { executable: boolean; chmod?: boolean }) =>
    Effect.gen(function* () {
      const realRoot = yield* fs.realPath(root)
      const realFile = yield* fs.realPath(file)
      const relative = path.relative(realRoot, realFile)
      if (relative === '' || relative === '..' || relative.startsWith('..' + path.sep) || path.isAbsolute(relative))
        return yield* fail('unsafe-archive', 'installed file resolves outside its directory')
      if (options.chmod && platform !== 'win32') yield* fs.chmod(realFile, 0o755)
      const info = yield* fs.stat(realFile)
      const executable = !options.executable || platform === 'win32' || (info.mode & 0o111) !== 0
      if (info.type !== 'File' || !executable) return yield* fail('unsafe-archive', 'installed file is not executable')
      return realFile
    }).pipe(orFail('install-failed', 'could not inspect the installed file'))

  /** Content and modification time of a lock file, or none when it cannot be read. */
  const lockSnapshot = (lockFile: string) =>
    Effect.gen(function* () {
      const owner = yield* fs.readFileString(lockFile)
      const mtime = (yield* fs.stat(lockFile)).mtime
      return Option.map(mtime, time => ({ owner, mtime: time.getTime() }))
    }).pipe(Effect.orElseSucceed(() => Option.none<{ readonly owner: string; readonly mtime: number }>()))

  /** True only while `lockFile` still carries `token`. */
  const ownsLock = (lockFile: string, token: string) =>
    fs.readFileString(lockFile).pipe(
      Effect.map(owner => owner === token),
      Effect.orElseSucceed(() => false),
    )

  /** An install lock across processes. The holder refreshes its timestamp while it holds it; another process removes
   *  it only when it is stale and still the same lock (owner and timestamp unchanged) on a second look. */
  const acquireLock = (lockFile: string) =>
    Effect.gen(function* () {
      const token = String(process.pid) + ':' + randomUUID()
      yield* Effect.acquireRelease(
        Effect.gen(function* () {
          for (let attempt = 0; attempt < limits.lockAttempts; attempt += 1) {
            const acquired = yield* fs.writeFileString(lockFile, token, { flag: 'wx' }).pipe(
              Effect.as(true),
              Effect.catchIf(isAlreadyExists, () => Effect.succeed(false)),
            )
            if (acquired) return
            const seen = yield* lockSnapshot(lockFile)
            const now = yield* Clock.currentTimeMillis
            if (Option.isSome(seen) && now - seen.value.mtime > limits.lockStaleMs) {
              const again = yield* lockSnapshot(lockFile)
              if (
                Option.isSome(again) &&
                again.value.owner === seen.value.owner &&
                again.value.mtime === seen.value.mtime
              )
                yield* fs.remove(lockFile, { force: true })
              continue
            }
            yield* Effect.sleep(limits.lockRetryMs)
          }
          return yield* fail('busy', 'install lock is held by another process')
        }).pipe(orFail('install-failed', 'could not take the install lock')),
        () =>
          Effect.gen(function* () {
            if (yield* ownsLock(lockFile, token)) yield* fs.remove(lockFile, { force: true })
          }).pipe(Effect.ignore),
      )
      const refresh = Effect.gen(function* () {
        if (!(yield* ownsLock(lockFile, token))) return
        const now = new Date(yield* Clock.currentTimeMillis)
        yield* fs.utimes(lockFile, now, now)
      }).pipe(Effect.ignore)
      yield* refresh.pipe(Effect.delay(limits.lockRefreshMs), Effect.forever, Effect.forkScoped)
    })

  const runChecked = (
    command: string,
    args: readonly string[],
    options: { readonly timeoutMs: number; readonly cwd?: string; readonly env?: Record<string, string> },
  ) =>
    runner
      .run(command, args, {
        timeoutMs: options.timeoutMs,
        ...(options.cwd ? { cwd: options.cwd } : {}),
        ...(options.env ? { env: options.env, extendEnv: true } : {}),
      })
      .pipe(
        Effect.mapError(() => fail('install-failed', 'could not run ' + path.basename(command))),
        Effect.flatMap(result =>
          result.exitCode === 0
            ? Effect.succeed(result.stdout)
            : Effect.fail(fail('install-failed', path.basename(command) + ' exited with ' + result.exitCode)),
        ),
      )

  // ── Binary distribution ──────────────────────────────────────────────────

  const download = (url: string, file: string, sha256: string | undefined) =>
    Effect.gen(function* () {
      const hash = createHash('sha256')
      let size = 0
      yield* httpsGet(url, fail('download-failed', 'archive download failed')).pipe(
        Effect.flatMap(response =>
          response.stream.pipe(
            Stream.mapEffect(chunk => {
              size += chunk.byteLength
              if (size > limits.maxArchiveBytes)
                return Effect.fail(fail('unsafe-archive', 'archive exceeds the size cap'))
              hash.update(chunk)
              return Effect.succeed(chunk)
            }),
            Stream.run(fs.sink(file)),
          ),
        ),
        orFail('download-failed', 'archive download failed'),
        Effect.timeoutOrElse({
          duration: limits.archiveTimeoutMs,
          orElse: () => Effect.fail(fail('download-failed', 'archive download timed out')),
        }),
      )
      if (sha256 !== undefined && hash.digest('hex') !== sha256.toLowerCase())
        return yield* fail('integrity-failed', 'archive does not match its declared sha256')
    })

  const extract = (archive: string, kind: Exclude<ReturnType<typeof acpArchiveKind>, 'raw'>, into: string) =>
    Effect.gen(function* () {
      const useUnzip = kind === 'zip' && platform !== 'win32'
      const compression = kind === 'tar-gz' ? 'z' : kind === 'tar-bz2' ? 'j' : ''
      const list = (verbose: boolean) =>
        useUnzip
          ? runChecked('unzip', [verbose ? '-Z' : '-Z1', archive], { timeoutMs: limits.extractTimeoutMs })
          : runChecked('tar', ['-t' + (verbose ? 'v' : '') + compression + 'f', archive], {
              timeoutMs: limits.extractTimeoutMs,
            })
      const listing = yield* list(false)
      if (listing.length > limits.maxArchiveListingBytes)
        return yield* fail('unsafe-archive', 'archive listing too long')
      if (!isSafeArchiveListing(listing)) return yield* fail('unsafe-archive', 'archive contains an unsafe path')
      // Links could point the extracted command, or a later entry, outside the install directory.
      const verbose = yield* list(true)
      const entries = listing.split(/\r?\n/).filter(entry => entry.trim().length > 0).length
      if (
        verbose.length > limits.maxArchiveListingBytes ||
        !isRegularArchiveListing(verbose, useUnzip ? 'zipinfo' : 'tar', entries)
      )
        return yield* fail('unsafe-archive', 'archive contains a link or a special file')
      if (useUnzip) {
        yield* runChecked('unzip', ['-q', archive, '-d', into], { timeoutMs: limits.extractTimeoutMs })
        return
      }
      const flag = kind === 'tar-gz' ? '-xzf' : kind === 'tar-bz2' ? '-xjf' : '-xf'
      yield* runChecked('tar', [flag, archive, '-C', into], { timeoutMs: limits.extractTimeoutMs })
    })

  const installBinary = (agent: AcpRegistryIndexAgent, distribution: AcpSelectedDistribution) =>
    Effect.gen(function* () {
      const binary = distribution.binary
      if (!binary) return yield* fail('unsupported-distribution', 'no binary for this platform')
      const segments = safeRelativeSegments(binary.entry.cmd)
      if (!segments) return yield* fail('unsafe-archive', 'registry command path is unsafe')
      // ACP agents start without a shell, so a Windows wrapper script cannot run.
      if (platform === 'win32' && WINDOWS_WRAPPER.test(binary.entry.cmd))
        return yield* fail('unsupported-distribution', 'registry command is a Windows wrapper script')
      const installRoot = path.join(agentDir(agent.id), agent.version, binary.target)
      const executable = path.join(installRoot, ...segments)
      if (yield* exists(executable)) return yield* containedFile(installRoot, executable, { executable: true })

      yield* fs.makeDirectory(path.dirname(installRoot), { recursive: true })
      yield* acquireLock(installRoot + '.lock')
      if (yield* exists(executable)) return yield* containedFile(installRoot, executable, { executable: true })

      const staging = yield* fs.makeTempDirectoryScoped({
        directory: path.dirname(installRoot),
        prefix: '.' + binary.target + '-staging-',
      })
      const extracted = path.join(staging, 'extracted')
      yield* fs.makeDirectory(extracted, { recursive: true })
      const kind = acpArchiveKind(binary.entry.archive)
      const archive = path.join(staging, 'download')
      yield* download(binary.entry.archive, archive, binary.entry.sha256)
      if (kind === 'raw') {
        const staged = path.join(extracted, ...segments)
        yield* fs.makeDirectory(path.dirname(staged), { recursive: true })
        yield* fs.rename(archive, staged)
      } else {
        yield* extract(archive, kind, extracted)
      }
      const staged = path.join(extracted, ...segments)
      if (!(yield* exists(staged))) return yield* fail('unsafe-archive', 'archive does not contain its command')
      yield* containedFile(extracted, staged, { executable: true, chmod: true })
      yield* fs.remove(installRoot, { recursive: true, force: true })
      yield* fs.rename(extracted, installRoot)
      return yield* containedFile(installRoot, executable, { executable: true })
    }).pipe(Effect.scoped, orFail('install-failed', 'binary install failed'))

  // ── Package distributions ────────────────────────────────────────────────

  /** npm as a node script where possible: a Windows npm.cmd would route through cmd.exe, which mangles paths
   *  with spaces. */
  const npmInvocation = Effect.gen(function* () {
    const npm = resolveCommand('npm')
    if (!npm) return yield* fail('runner-unavailable', 'npm is not on PATH')
    const siblingNode = path.join(path.dirname(npm), platform === 'win32' ? 'node.exe' : 'node')
    const node = (yield* exists(siblingNode)) ? siblingNode : resolveCommand('node')
    if (!node) return yield* fail('runner-unavailable', 'node is not on PATH')
    const cli = path.join(path.dirname(npm), 'node_modules', 'npm', 'bin', 'npm-cli.js')
    if (platform === 'win32' && WINDOWS_WRAPPER.test(npm) && (yield* exists(cli)))
      return { node, command: node, prefix: [cli] }
    return { node, command: npm, prefix: [] as string[] }
  })

  const npmCommandName = (agentId: string, packageName: string, bin: (typeof npmManifestSchema.Type)['bin']) => {
    const base = packageName.split('/').pop() ?? packageName
    if (typeof bin === 'string') return base
    const names = Object.keys(bin).sort()
    if (names.length === 1) return names[0]
    if (bin[base] !== undefined) return base
    if (bin[agentId] !== undefined) return agentId
    return new Set(Object.values(bin)).size === 1 ? names[0] : undefined
  }

  const installNpx = (agent: AcpRegistryIndexAgent, distribution: AcpSelectedDistribution, spec: string) =>
    Effect.gen(function* () {
      const npm = yield* npmInvocation
      const root = path.join(agentDir(agent.id), agent.version, 'npm')
      yield* fs.makeDirectory(root, { recursive: true })
      yield* runChecked(
        npm.command,
        [...npm.prefix, 'install', '--global', '--prefix', root, '--no-audit', '--no-fund', '--loglevel=error', spec],
        { timeoutMs: limits.packageInstallTimeoutMs, cwd: root },
      )
      const identity = parsePackageSpec(spec, 'npx')
      const nameSegments = identity.name.split('/')
      const packageRoot =
        platform === 'win32'
          ? path.join(root, 'node_modules', ...nameSegments)
          : path.join(root, 'lib', 'node_modules', ...nameSegments)
      const manifestFile = path.join(packageRoot, 'package.json')
      const info = yield* fs.stat(manifestFile)
      if (Number(info.size) > limits.maxPackageManifestBytes)
        return yield* fail('install-failed', 'package manifest too large')
      const manifest = decodeNpmManifest(yield* fs.readFileString(manifestFile)).pipe(Option.getOrUndefined)
      if (!manifest || manifest.name !== identity.name || manifest.version !== identity.version)
        return yield* fail('install-failed', 'installed package does not match the registry')
      const name = npmCommandName(agent.id, identity.name, manifest.bin)
      const relative =
        name === undefined ? undefined : typeof manifest.bin === 'string' ? manifest.bin : manifest.bin[name]
      const segments = relative === undefined ? undefined : safeRelativeSegments(relative)
      if (!segments) return yield* fail('install-failed', 'package has no usable command')
      const script = yield* containedFile(packageRoot, path.join(packageRoot, ...segments), { executable: false })
      return {
        command: npm.node,
        args: [script, ...distribution.args],
        installedPath: script,
      }
    })

  const installUvx = (agent: AcpRegistryIndexAgent, distribution: AcpSelectedDistribution, spec: string) =>
    Effect.gen(function* () {
      const uv = resolveCommand('uv')
      if (!uv) return yield* fail('runner-unavailable', 'uv is not on PATH')
      const root = path.join(agentDir(agent.id), agent.version, 'python')
      const bin = path.join(root, 'bin')
      yield* fs.makeDirectory(root, { recursive: true })
      yield* runChecked(uv, ['tool', 'install', '--force', spec], {
        timeoutMs: limits.packageInstallTimeoutMs,
        cwd: root,
        env: { UV_TOOL_DIR: root, UV_TOOL_BIN_DIR: bin },
      })
      const identity = parsePackageSpec(spec, 'uvx')
      const base = identity.name.split('/').pop() ?? identity.name
      const candidates = [...new Set([agent.id, base, base.replace(/-acp$/, '')])].filter(name =>
        COMMAND_NAME.test(name),
      )
      for (const name of candidates) {
        const file = path.join(bin, platform === 'win32' ? name + '.exe' : name)
        if (!(yield* exists(file))) continue
        const executable = yield* containedFile(root, file, { executable: true })
        return { command: executable, args: [...distribution.args], installedPath: executable }
      }
      return yield* fail('install-failed', 'installed tool has no usable command')
    })

  // ── Receipts ─────────────────────────────────────────────────────────────

  const readReceipt = (agentId: string, distribution: AcpRegistryDistribution) =>
    Effect.gen(function* () {
      const text = yield* fs.readFileString(receiptFile(agentId, distribution)).pipe(Effect.option)
      if (Option.isNone(text)) return undefined
      const receipt = Option.getOrUndefined(decodeReceipt(text.value))
      if (!receipt || receipt.agentId !== agentId || receipt.distribution !== distribution) return undefined
      // The installed file must still exist and still resolve inside the agent's directory.
      const contained = yield* containedFile(agentDir(agentId), receipt.installedPath, { executable: false }).pipe(
        Effect.option,
      )
      return Option.isSome(contained) ? receipt : undefined
    })

  const findReceipt = (agentId: string, preference: AcpDistributionPreference) =>
    Effect.gen(function* () {
      for (const distribution of preference === 'auto' ? DISTRIBUTION_ORDER : [preference]) {
        const receipt = yield* readReceipt(agentId, distribution)
        if (receipt) return receipt
      }
      return undefined
    })

  const reserve = (agentId: string) =>
    Effect.flatMap(Clock.currentTimeMillis, now =>
      Ref.update(reservations, current => {
        const next = new Map([...current].filter(([, expiresAt]) => expiresAt > now))
        next.set(agentId, now + limits.preparedReservationMs)
        return next
      }),
    )
  const release = (agentId: string) =>
    Ref.update(reservations, current => {
      if (!current.has(agentId)) return current
      const next = new Map(current)
      next.delete(agentId)
      return next
    })
  const isReserved = (agentId: string) =>
    Effect.flatMap(Clock.currentTimeMillis, now =>
      Ref.get(reservations).pipe(Effect.map(current => (current.get(agentId) ?? 0) > now)),
    )

  // ── Operations ───────────────────────────────────────────────────────────

  const prepare = Effect.fn('AcpRegistry.prepare')(function* (input: AcpRegistryPrepareInput) {
    const index = yield* refreshIndex
    const agent = index.agents.find(candidate => candidate.id === input.agentId)
    if (!agent) return yield* fail('not-found', 'agent is not in the index')
    const preference = input.distribution ?? 'auto'
    const distribution = selectAcpDistribution(agent, preference, target, runnerAvailable)
    if (!distribution) return yield* fail('unsupported-distribution', 'no distribution for this platform')
    return yield* exclusive(
      agent.id,
      Effect.gen(function* () {
        const existing = yield* readReceipt(agent.id, distribution.kind)
        if (!existing || existing.version !== agent.version) {
          const installed =
            distribution.kind === 'binary'
              ? yield* installBinary(agent, distribution).pipe(
                  Effect.map(command => ({ command, args: [...distribution.args], installedPath: command })),
                )
              : distribution.kind === 'npx'
                ? yield* installNpx(agent, distribution, distribution.packageSpec ?? '')
                : yield* installUvx(agent, distribution, distribution.packageSpec ?? '')
          const receipt: Receipt = {
            agentId: agent.id,
            version: agent.version,
            distribution: distribution.kind,
            command: installed.command,
            args: installed.args,
            agentArgs: [...distribution.args],
            env: { ...distribution.env },
            installedPath: installed.installedPath,
          }
          yield* writeAtomic(receiptFile(agent.id, distribution.kind), encodeReceipt(receipt))
        }
        yield* reserve(agent.id)
        return {
          agentId: agent.id,
          version: agent.version,
          distribution: distribution.kind,
          integrity: distribution.binary?.entry.sha256 === undefined ? ('https-only' as const) : ('sha256' as const),
          prepared: true as const,
        }
      }).pipe(orFail('install-failed', 'prepare failed')),
    )
  })

  const uninstall = Effect.fn('AcpRegistry.uninstall')(function* (input: AcpRegistryUninstallInput) {
    const agentId = input.agentId
    return yield* exclusive(
      agentId,
      Effect.gen(function* () {
        const { instances } = yield* settings.get
        const referenced = Object.values(instances).some(
          instance =>
            instance.driver === 'acp-registry' &&
            (instance.config?.source ?? 'registry') === 'registry' &&
            instance.config?.agentId === agentId,
        )
        if (referenced) return yield* fail('in-use', 'a registry instance still uses this agent')
        if (yield* isReserved(agentId)) return { agentId, removed: false }
        const directory = agentDir(agentId)
        if (!(yield* fs.exists(directory))) return { agentId, removed: false }
        yield* fs.remove(directory, { recursive: true, force: true })
        return { agentId, removed: true }
      }).pipe(orFail('uninstall-failed', 'could not remove the agent files')),
    )
  })

  /** A command the user typed: an absolute path (`~/` expanded) that must exist, or a bare name looked up on PATH. */
  const resolveUserCommand = (command: string) =>
    Effect.gen(function* () {
      const trimmed = command.trim()
      if (trimmed === '') return undefined
      if (!/[\\/]/.test(trimmed)) return resolveCommand(trimmed) ?? undefined
      const expanded = /^~[\\/]/.test(trimmed) ? path.join(homedir(), trimmed.slice(2)) : trimmed
      if (!path.isAbsolute(expanded)) return undefined
      const info = yield* fs.stat(expanded).pipe(Effect.option)
      return Option.isSome(info) && info.value.type === 'File' ? expanded : undefined
    })

  const userCommand = (command: string) =>
    Effect.gen(function* () {
      const resolved = yield* resolveUserCommand(command)
      if (!resolved) return yield* unavailable('not-installed', ACP_LAUNCH_MESSAGES.commandMissing)
      if (platform === 'win32' && WINDOWS_WRAPPER.test(resolved))
        return yield* unavailable('invalid-config', ACP_LAUNCH_MESSAGES.windowsWrapper)
      return resolved
    })

  const launch = Effect.fn('AcpRegistry.launch')(function* (input: HarnessLauncherInput) {
    if (input.instance.driver !== 'acp-registry')
      return yield* unavailable('invalid-config', ACP_LAUNCH_MESSAGES.wrongDriver)
    const config = input.instance.config ?? {}
    const environment = { ...input.environment }
    if (config.source === 'local') {
      if (!config.commandPath) return yield* unavailable('invalid-config', ACP_LAUNCH_MESSAGES.notConfigured)
      const command = yield* userCommand(config.commandPath)
      return { command, args: [...(config.commandArgs ?? [])], env: environment }
    }
    const agentId = config.agentId
    if (!agentId) return yield* unavailable('invalid-config', ACP_LAUNCH_MESSAGES.notConfigured)
    const preference = config.distribution ?? 'auto'
    const receipt = yield* findReceipt(agentId, preference)
    if (config.commandPath) {
      const command = yield* userCommand(config.commandPath)
      let agentArgs: readonly string[] = receipt?.agentArgs ?? []
      let agentEnv: Readonly<Record<string, string>> = receipt?.env ?? {}
      if (!receipt) {
        const index = yield* offlineIndex
        const agent = Option.isSome(index) ? index.value.agents.find(candidate => candidate.id === agentId) : undefined
        const distribution = agent ? selectAcpDistribution(agent, preference, target) : undefined
        agentArgs = distribution?.args ?? []
        agentEnv = distribution?.env ?? {}
      }
      return { command, args: [...agentArgs], env: { ...agentEnv, ...environment } }
    }
    if (!receipt) return yield* unavailable('not-prepared', ACP_LAUNCH_MESSAGES.notPrepared)
    if (platform === 'win32' && receipt.distribution === 'binary' && WINDOWS_WRAPPER.test(receipt.command))
      return yield* unavailable('unsupported-platform', ACP_LAUNCH_MESSAGES.unsupportedWrapper)
    if (!(yield* exists(receipt.command)))
      return yield* unavailable('runner-unavailable', ACP_LAUNCH_MESSAGES.runnerMissing)
    yield* release(agentId)
    return {
      command: receipt.command,
      args: [...receipt.args],
      env: { ...receipt.env, ...environment },
      version: receipt.version,
    }
  })

  return AcpRegistry.of({ search, prepare, uninstall, launch })
})

/** The ACP Registry service. Requires an HttpClient (FetchHttpClient in main), the platform FileSystem and Path,
 *  the CommandRunner and the Harness Settings store. */
export const acpRegistryLayer = (options: AcpRegistryOptions) => Layer.effect(AcpRegistry, makeAcpRegistry(options))
