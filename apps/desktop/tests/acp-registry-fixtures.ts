import { createHash } from 'node:crypto'
import * as nodePath from 'node:path'

import * as NodePath from '@effect/platform-node/NodePath'
import { HarnessSettingsStore } from '@watchtower/core/ports/harness-settings'
import { type CommandRun, makeRecordingCommandRunner } from '@watchtower/core/ports/process'
import {
  ACP_REGISTRY_INDEX_URL,
  acpRegistryLayer,
  type AcpRegistryOptions,
} from '@watchtower/infrastructure/agent-harnesses/acp-registry/index'
import * as Context from 'effect/Context'
import * as Effect from 'effect/Effect'
import * as FileSystem from 'effect/FileSystem'
import * as FetchHttpClient from 'effect/http/FetchHttpClient'
import * as HttpClient from 'effect/http/HttpClient'
import * as HttpClientError from 'effect/http/HttpClientError'
import * as HttpClientResponse from 'effect/http/HttpClientResponse'
import * as Layer from 'effect/Layer'
import * as Option from 'effect/Option'
import * as PlatformError from 'effect/PlatformError'
import * as Sink from 'effect/Sink'

import { harnessSettingsMemoryLayer } from '../src/platform/electron/main/harness-settings-store.js'

export const USER_DATA = nodePath.resolve('/virtual/userdata')
export const TOOLS = nodePath.join(USER_DATA, 'tools')
export const CACHE_FILE = nodePath.join(USER_DATA, 'caches', 'acp-registry', 'registry.json')

const encoder = new TextEncoder()
const decoder = new TextDecoder()

/** An archive the fake `tar` understands: JSON with the files it contains, an optional raw listing and an optional
 *  verbose listing (`tar -tv` or `unzip -Z`); without one, every entry is listed as a regular file. */
export function fakeArchive(entries: Record<string, string>, listing?: string, verbose?: string): string {
  return JSON.stringify({ entries, listing, verbose })
}
export const sha256 = (text: string) => createHash('sha256').update(text).digest('hex')

const notFound = (method: string, path: string) =>
  PlatformError.systemError({ _tag: 'NotFound', module: 'FileSystem', method, pathOrDescriptor: path })

/** In-memory FileSystem: files, directories, modes and optional symlinks. */
export function makeMemoryFileSystem() {
  const files = new Map<string, Uint8Array>()
  const modes = new Map<string, number>()
  const dirs = new Set<string>()
  const links = new Map<string, string>()
  const mtimes = new Map<string, number>()
  let temp = 0
  const norm = (path: string) => nodePath.resolve(path)
  const within = (path: string, root: string) => path === root || path.startsWith(root + nodePath.sep)
  const addDir = (path: string) => {
    for (let current = norm(path); !dirs.has(current); current = nodePath.dirname(current)) {
      dirs.add(current)
      if (nodePath.dirname(current) === current) break
    }
  }
  const writeFile = (path: string, data: Uint8Array, mode = 0o644) => {
    addDir(nodePath.dirname(norm(path)))
    files.set(norm(path), data)
    if (!modes.has(norm(path))) modes.set(norm(path), mode)
    mtimes.delete(norm(path))
  }
  const removeTree = (root: string) => {
    for (const key of [...files.keys()]) if (within(key, root)) files.delete(key)
    for (const key of [...dirs]) if (within(key, root)) dirs.delete(key)
  }
  const exists = (path: string) => files.has(norm(path)) || dirs.has(norm(path))
  const append = (path: string, chunk: Uint8Array) =>
    Effect.sync(() => {
      const current = files.get(norm(path)) ?? new Uint8Array()
      const next = new Uint8Array(current.byteLength + chunk.byteLength)
      next.set(current)
      next.set(chunk, current.byteLength)
      files.set(norm(path), next)
    })
  const alreadyExists = (method: string, path: string) =>
    PlatformError.systemError({ _tag: 'AlreadyExists', module: 'FileSystem', method, pathOrDescriptor: path })
  const resolveLinks = (path: string) => links.get(norm(path)) ?? norm(path)

  const fileSystem = FileSystem.makeNoop({
    exists: path => Effect.succeed(exists(path)),
    makeDirectory: path => Effect.sync(() => addDir(path)),
    writeFileString: (path, data, options) =>
      Effect.suspend(() => {
        if (options?.flag === 'wx' && exists(path)) return Effect.fail(alreadyExists('writeFileString', path))
        writeFile(path, encoder.encode(data))
        return Effect.void
      }),
    readFileString: path =>
      Effect.suspend(() => {
        const data = files.get(resolveLinks(path))
        return data ? Effect.succeed(decoder.decode(data)) : Effect.fail(notFound('readFileString', path))
      }),
    /** Write-only handles: enough for staged writes. */
    open: (path, options) =>
      Effect.suspend(() => {
        if (options?.flag === 'wx' && exists(path)) return Effect.fail(alreadyExists('open', path))
        writeFile(path, new Uint8Array(), options?.mode)
        const unsupported = Effect.die('not implemented')
        const handle: FileSystem.File = {
          [FileSystem.FileTypeId]: FileSystem.FileTypeId,
          stat: unsupported,
          seek: () => unsupported,
          sync: Effect.void,
          read: () => unsupported,
          readAlloc: () => unsupported,
          truncate: () => unsupported,
          write: buffer => Effect.as(append(path, buffer), buffer.byteLength),
          writeAll: buffer => append(path, buffer),
        }
        return Effect.succeed(handle)
      }),
    rename: (from, to) =>
      Effect.suspend(() => {
        const source = norm(from)
        const target = norm(to)
        const sourceFile = files.get(source)
        if (sourceFile) {
          writeFile(target, sourceFile, modes.get(source))
          files.delete(source)
          return Effect.void
        }
        if (!dirs.has(source)) return Effect.fail(notFound('rename', from))
        removeTree(target)
        for (const [key, data] of [...files])
          if (within(key, source)) {
            writeFile(target + key.slice(source.length), data, modes.get(key))
            files.delete(key)
          }
        for (const key of [...dirs])
          if (within(key, source)) {
            dirs.delete(key)
            addDir(target + key.slice(source.length))
          }
        return Effect.void
      }),
    remove: (path, options) =>
      Effect.suspend(() => {
        if (!exists(path)) return options?.force ? Effect.void : Effect.fail(notFound('remove', path))
        removeTree(norm(path))
        return Effect.void
      }),
    realPath: path =>
      Effect.suspend(() =>
        exists(path) || links.has(norm(path))
          ? Effect.succeed(resolveLinks(path))
          : Effect.fail(notFound('realPath', path)),
      ),
    chmod: (path, mode) => Effect.sync(() => void modes.set(norm(path), mode)),
    utimes: (path, _atime, mtime) =>
      Effect.suspend(() => {
        if (!files.has(norm(path))) return Effect.fail(notFound('utimes', path))
        mtimes.set(norm(path), new Date(mtime).getTime())
        return Effect.void
      }),
    stat: path =>
      Effect.suspend(() => {
        const real = resolveLinks(path)
        if (!exists(real)) return Effect.fail(notFound('stat', path))
        const info = {
          type: files.has(real) ? 'File' : 'Directory',
          mode: modes.get(real) ?? 0o755,
          size: BigInt(files.get(real)?.byteLength ?? 0),
          mtime: Option.some(new Date(mtimes.get(real) ?? 0)),
        }
        return Effect.succeed(info as unknown as FileSystem.File.Info)
      }),
    sink: path =>
      Sink.suspend(() => {
        writeFile(path, new Uint8Array())
        return Sink.forEach((chunk: Uint8Array) => append(path, chunk))
      }),
    makeTempDirectoryScoped: options =>
      Effect.acquireRelease(
        Effect.sync(() => {
          temp += 1
          const directory = nodePath.join(options?.directory ?? USER_DATA, (options?.prefix ?? 'tmp-') + temp)
          addDir(directory)
          return directory
        }),
        directory => Effect.sync(() => removeTree(norm(directory))),
      ),
  })

  return {
    fileSystem,
    layer: Layer.succeed(FileSystem.FileSystem, fileSystem),
    files,
    modes,
    links,
    mtimes,
    exists,
    read: (path: string) => decoder.decode(files.get(norm(path)) ?? new Uint8Array()),
    write: (path: string, text: string, mode?: number) => writeFile(path, encoder.encode(text), mode),
    list: (root: string) => [...files.keys()].filter(key => within(key, norm(root))),
  }
}
export type MemoryFileSystem = ReturnType<typeof makeMemoryFileSystem>

type Route = () => { status?: number; body: string; headers?: Record<string, string> } | 'network-error'

/** Fake HttpClient answering from a route table and counting requests per URL. */
export function makeFakeHttp(routes: Record<string, Route>) {
  const calls: string[] = []
  /** The fetch `redirect` mode each request ran with. */
  const redirectModes: Array<RequestRedirect | undefined> = []
  const client = HttpClient.make((request, url, _signal, fiber) => {
    const href = url.toString()
    calls.push(href)
    redirectModes.push(Context.getOrUndefined(fiber.context, FetchHttpClient.RequestInit)?.redirect)
    const route = routes[href]
    const answer = route ? route() : { status: 404, body: '' }
    if (answer === 'network-error')
      return Effect.fail(
        new HttpClientError.HttpClientError({
          reason: new HttpClientError.TransportError({ request, description: 'offline' }),
        }),
      )
    return Effect.succeed(
      HttpClientResponse.fromWeb(
        request,
        new Response(answer.body, {
          status: answer.status ?? 200,
          ...(answer.headers ? { headers: answer.headers } : {}),
        }),
      ),
    )
  })
  return { layer: Layer.succeed(HttpClient.HttpClient, client), calls, redirectModes, routes }
}

/** Fake package managers and archivers over the memory file system. */
export function makeFakeCommands(memory: MemoryFileSystem, overrides: { exitCode?: number } = {}) {
  const respond: CommandRun = (command, args, options) =>
    Effect.sync(() => {
      const exitCode = overrides.exitCode ?? 0
      const name = nodePath.basename(command).replace(/[.](?:exe|cmd)$/i, '')
      if (name === 'tar' || name === 'unzip') {
        const listingFlag = args.find(arg => /^-t/.test(arg) || arg === '-Z1' || arg === '-Z')
        const archivePath = args.find(arg => nodePath.basename(arg) === 'download') ?? ''
        const archive = JSON.parse(memory.read(archivePath)) as {
          entries: Record<string, string>
          listing?: string
          verbose?: string
        }
        const names = archive.listing ?? Object.keys(archive.entries).join('\n')
        if (listingFlag === '-Z' || listingFlag?.startsWith('-tv')) {
          const regular = names
            .split('\n')
            .filter(name => name.trim().length > 0)
            .map(name => '-rw-r--r--  3.0 unx       12 tx defN 24-Jan-01 00:00 ' + name)
          const header =
            listingFlag === '-Z' ? ['Archive:  download', 'Zip file size: 1 bytes, number of entries: 1'] : []
          return { stdout: archive.verbose ?? [...header, ...regular].join('\n'), exitCode }
        }
        if (listingFlag) return { stdout: names, exitCode }
        const into = args.includes('-C') ? args[args.indexOf('-C') + 1] : args[args.indexOf('-d') + 1]
        for (const [entry, content] of Object.entries(archive.entries))
          memory.write(nodePath.join(into, entry), content)
        return { stdout: '', exitCode }
      }
      if (name === 'node' && args.includes('install')) return npmInstall(args, exitCode)
      if (name === 'npm') return npmInstall(args, exitCode)
      if (name === 'uv') {
        const bin = options?.env?.['UV_TOOL_BIN_DIR'] ?? ''
        const spec = args[args.length - 1] ?? ''
        const base = spec.split(/==|@/)[0] ?? spec
        memory.write(nodePath.join(bin, base), '#!/bin/sh', 0o755)
        return { stdout: 'raw uv output with /secret/path', exitCode }
      }
      return { stdout: '', exitCode: 127 }
    })
  const npmInstall = (args: readonly string[], exitCode: number) => {
    const root = args[args.indexOf('--prefix') + 1] ?? ''
    const spec = args[args.length - 1] ?? ''
    const at = spec.lastIndexOf('@')
    const packageName = spec.slice(0, at)
    const version = spec.slice(at + 1)
    const packageRoot = nodePath.join(root, 'lib', 'node_modules', ...packageName.split('/'))
    memory.write(
      nodePath.join(packageRoot, 'package.json'),
      JSON.stringify({ name: packageName, version, bin: { [packageName.split('/').pop() ?? '']: 'dist/cli.js' } }),
    )
    memory.write(nodePath.join(packageRoot, 'dist', 'cli.js'), 'console.log(1)')
    return { stdout: 'npm noise', exitCode }
  }
  return makeRecordingCommandRunner(respond)
}

export interface WorldOptions {
  readonly index?: unknown
  readonly route?: Route
  readonly archives?: Record<string, Route>
  readonly commands?: Record<string, string | null>
  readonly platform?: NodeJS.Platform
  readonly arch?: string
  readonly memory?: MemoryFileSystem
  readonly settings?: Layer.Layer<HarnessSettingsStore>
  readonly exitCode?: number
}

export const DEFAULT_COMMANDS: Record<string, string | null> = {
  npm: '/usr/bin/npm',
  node: '/usr/bin/node',
  uv: '/usr/bin/uv',
  tar: '/usr/bin/tar',
}

/** A complete ACP Registry service over fakes. */
export function makeWorld(options: WorldOptions = {}) {
  const memory = options.memory ?? makeMemoryFileSystem()
  const http = makeFakeHttp({
    [ACP_REGISTRY_INDEX_URL]: options.route ?? (() => ({ body: JSON.stringify(options.index ?? { agents: [] }) })),
    ...options.archives,
  })
  const commands = makeFakeCommands(memory, options.exitCode === undefined ? {} : { exitCode: options.exitCode })
  const table = { ...DEFAULT_COMMANDS, ...options.commands }
  const serviceOptions: AcpRegistryOptions = {
    userDataDir: USER_DATA,
    platform: options.platform ?? 'linux',
    arch: options.arch ?? 'x64',
    resolveCommand: command => table[command] ?? null,
  }
  const layer = acpRegistryLayer(serviceOptions).pipe(
    Layer.provide(
      Layer.mergeAll(
        memory.layer,
        http.layer,
        commands.layer,
        NodePath.layer,
        options.settings ?? harnessSettingsMemoryLayer(),
      ),
    ),
  )
  return { memory, http, commands, layer }
}
