import type { HarnessLaunch } from '@watchtower/core/ports/harness-launchers'
import { HarnessAuthRpcError, harnessAuthRpcMessages } from '@watchtower/shared/rpc/harness-auth'
import type * as Cause from 'effect/Cause'
import * as Effect from 'effect/Effect'
import { ChildProcess, ChildProcessSpawner } from 'effect/process'
import * as Queue from 'effect/Queue'
import * as Schema from 'effect/Schema'
import type * as Scope from 'effect/Scope'
import * as Stream from 'effect/Stream'

import { platformSpawnCommand } from '../../process/executable.js'
import { type AntigravityAuthorization, authorizationFromLine, browserMarker } from '../antigravity/oauth.js'
import { childExited, closeChildProcess, JsonRpcClient, spawnJsonRpcStdio } from '../drivers/json-rpc.js'
import { killProcessTree, terminateProcessGroup } from '../process-tree.js'

export const authError = (code: HarnessAuthRpcError['code'], message: string = harnessAuthRpcMessages[code]) =>
  new HarnessAuthRpcError({ code, message })
const failed = () => authError('sign-in-failed')
const encoder = new TextEncoder()
const maxLineBytes = 1024 * 1024

const rawMethod = Schema.Struct({
  id: Schema.optional(Schema.String),
  methodId: Schema.optional(Schema.String),
  type: Schema.optional(Schema.String),
  vars: Schema.optional(Schema.Array(Schema.Struct({ name: Schema.String }))),
})
const initializeResponse = Schema.Struct({
  protocolVersion: Schema.Literals([1, 2]),
  agentInfo: Schema.optional(Schema.Struct({ name: Schema.String })),
  agentCapabilities: Schema.optional(
    Schema.Struct({
      auth: Schema.optional(Schema.Struct({ logout: Schema.optional(Schema.Unknown) })),
    }),
  ),
  info: Schema.optional(Schema.Struct({ name: Schema.String })),
  authMethods: Schema.optional(Schema.Array(rawMethod)),
})
const decodeInitializeResponse = Schema.decodeUnknownEffect(initializeResponse)

export interface RegistryAuthMethod {
  readonly id: string
  readonly type: 'agent' | 'env_var' | 'terminal'
  readonly variables: readonly string[]
}

export function registryAuthMethods(result: typeof initializeResponse.Type): readonly RegistryAuthMethod[] {
  const methods = new Map<string, RegistryAuthMethod>()
  for (const method of result.authMethods ?? []) {
    const id = method.id ?? method.methodId
    const type = method.type ?? 'agent'
    if (!id || !/^[\w./:-]{1,128}$/.test(id) || !['agent', 'env_var', 'terminal'].includes(type)) continue
    if (type === 'agent' || type === 'env_var' || type === 'terminal') {
      const variables =
        method.vars
          ?.map(variable => variable.name)
          .filter(name => /^[A-Z_][A-Z0-9_]{0,63}$/i.test(name))
          .slice(0, 8) ?? []
      methods.set(id, { id, type, variables })
      if (methods.size === 16) break
    }
  }
  return [...methods.values()]
}

const initialize = Effect.fn('HarnessAuth.initialize')(function* (rpc: JsonRpcClient) {
  return yield* decodeInitializeResponse(
    yield* rpc.request('initialize', {
      protocolVersion: 1,
      clientCapabilities: {},
      capabilities: {},
    }),
  ).pipe(Effect.mapError(failed))
})

const spawnSetupProcess = Effect.fn('HarnessAuth.spawnSetupProcess')(function* (
  launch: HarnessLaunch,
  args: readonly string[],
  env: Record<string, string>,
) {
  const spawner = yield* ChildProcessSpawner.ChildProcessSpawner
  const base = platformSpawnCommand(launch.command, args, process.platform)
  if (
    process.platform === 'win32' &&
    !launch.command.toLowerCase().endsWith('.exe') &&
    [launch.command, ...args].some(value => /[%!&|^<>()"\r\n]/.test(value))
  )
    return yield* failed()
  const input = yield* Queue.bounded<Uint8Array, Cause.Done>(16)
  const child = yield* spawner.spawn(
    ChildProcess.make(base.command, base.args, {
      env,
      extendEnv: false,
      windowsHide: true,
      ...(launch.cwd ? { cwd: launch.cwd } : {}),
      stdin: { stream: Stream.fromQueue(input), endOnDone: true },
      detached: process.platform !== 'win32',
      forceKillAfter: '1 second',
    }),
  )
  const close = () =>
    Effect.gen(function* () {
      yield* Queue.shutdown(input)
      yield* closeChildProcess(
        () =>
          Effect.gen(function* () {
            if (process.platform === 'win32') yield* killProcessTree(child.pid)
            else yield* Effect.promise(() => terminateProcessGroup(child.pid, 500))
            yield* child.kill()
          }),
        () => childExited(child),
        1000,
      )
    })
  yield* Effect.addFinalizer(() => close().pipe(Effect.ignore))
  return {
    child,
    write: (bytes: Uint8Array) => Queue.offer(input, bytes).pipe(Effect.asVoid),
    endInput: Queue.end(input),
    close,
  }
})

function setupLines<E>(stream: Stream.Stream<Uint8Array, E>) {
  let parts: Uint8Array[] = []
  let length = 0
  function flush(): string[] {
    if (!length) return []
    const line = Buffer.concat(parts, length).toString('utf8').replace(/\r$/, '')
    parts = []
    length = 0
    return [line]
  }
  return stream.pipe(
    Stream.mapEffect(chunk =>
      Effect.gen(function* () {
        const lines: string[] = []
        let offset = 0
        while (offset < chunk.byteLength) {
          const newline = chunk.indexOf(10, offset)
          const end = newline === -1 ? chunk.byteLength : newline
          const part = chunk.subarray(offset, end)
          length += part.byteLength
          if (length > maxLineBytes) return yield* failed()
          if (part.length) parts.push(part)
          if (newline !== -1) lines.push(...flush())
          offset = end + 1
        }
        return lines
      }),
    ),
    Stream.flatMap(Stream.fromIterable),
    Stream.concat(Stream.suspend(() => Stream.fromIterable(flush()))),
  )
}

/** Names match case-insensitively in both the instance overrides and the inherited environment. */
export function setupProcessEnvironment(
  launch: HarnessLaunch,
  base: NodeJS.ProcessEnv = process.env,
): Record<string, string> {
  const scrub = new Set(launch.scrubEnv?.map(key => key.toUpperCase()))
  const safe = Object.entries(base).filter(
    (entry): entry is [string, string] => typeof entry[1] === 'string' && !scrub.has(entry[0].toUpperCase()),
  )
  return { ...Object.fromEntries(safe), ...launch.env }
}

export type OnAuthorization = (authorization: AntigravityAuthorization) => Effect.Effect<void, HarnessAuthRpcError>

export const codeLogin = Effect.fn('HarnessAuth.codeLogin')(
  function* (launch: HarnessLaunch, onAuthorization: OnAuthorization, code: Effect.Effect<string>) {
    const env = Object.fromEntries(
      Object.entries(setupProcessEnvironment(launch)).filter(
        ([key]) => !['DISPLAY', 'WAYLAND_DISPLAY'].includes(key.toUpperCase()),
      ),
    )
    const process = yield* spawnSetupProcess(
      { ...launch, ...(launch.env.GEMINI_HOME ? { cwd: launch.env.GEMINI_HOME } : {}) },
      [...launch.args, '--login'],
      env,
    )
    yield* Effect.forkScoped(
      code.pipe(
        Effect.flatMap(value => process.write(encoder.encode(value + '\n'))),
        Effect.andThen(process.endInput),
        Effect.ignore,
      ),
    )
    const read = (stream: typeof process.child.stdout) =>
      setupLines(stream).pipe(
        Stream.runForEach(line => {
          const authorization = authorizationFromLine(line, 'code')
          return authorization ? onAuthorization(authorization) : Effect.void
        }),
      )
    const [, , exitCode] = yield* Effect.all(
      [read(process.child.stdout), read(process.child.stderr), process.child.exitCode],
      { concurrency: 'unbounded' },
    )
    if (Number(exitCode) !== 0) return yield* failed()
  },
  Effect.scoped,
  Effect.mapError(failed),
)

function browserEnvironment(executable: string): Record<string, string> {
  const helper = executable.replaceAll('\\', '/')
  if (/[\r\n\0]/.test(helper) || helper.includes('%s')) throw failed()
  const script = `process.stderr.write("${browserMarker}"+process.argv[1]+"\\n")`
  const quote = (value: string) => "'" + value.replaceAll("'", "'\"'\"'") + "'"
  const command = [helper, '-e', script, '--', '%s'].map(quote).join(' ')
  if (command.includes(process.platform === 'win32' ? ';' : ':')) throw failed()
  return { BROWSER: command, ELECTRON_RUN_AS_NODE: '1', PYTHONUNBUFFERED: '1' }
}

export const setupPeer = Effect.fn('HarnessAuth.setupPeer')(function* (
  launch: HarnessLaunch,
  onAuthorization?: OnAuthorization,
  browserExecutable = process.execPath,
): Effect.fn.Return<
  {
    readonly rpc: Pick<JsonRpcClient, 'request'>
    readonly initialized: typeof initializeResponse.Type
  },
  unknown,
  Scope.Scope | ChildProcessSpawner.ChildProcessSpawner
> {
  const env = setupProcessEnvironment(launch)
  let rpc: JsonRpcClient
  if (onAuthorization) {
    const browser = yield* Effect.try({ try: () => browserEnvironment(browserExecutable), catch: failed })
    const handle = yield* spawnSetupProcess(launch, launch.args, { ...env, ...browser })
    const observe = (line: string) => {
      const pending = authorizationFromLine(line, 'loopback')
      return pending ? onAuthorization(pending) : Effect.void
    }
    yield* Effect.forkScoped(setupLines(handle.child.stderr).pipe(Stream.runForEach(observe), Effect.ignore))
    rpc = yield* JsonRpcClient.make({
      input: setupLines(handle.child.stdout).pipe(
        Stream.tap(observe),
        Stream.filter(line => line.startsWith('{')),
        Stream.map(line => encoder.encode(line + '\n')),
      ),
      write: handle.write,
      close: handle.close,
    })
  } else {
    rpc = yield* JsonRpcClient.make(
      yield* spawnJsonRpcStdio(launch.command, launch.args, {
        ...(launch.cwd ? { cwd: launch.cwd } : {}),
        env,
        extendEnv: false,
      }),
    )
  }
  yield* Effect.forkScoped(
    rpc.incoming.pipe(
      Stream.runForEach(event =>
        event._tag === 'Request' ? rpc.respondError(event.id, -32601, 'Unsupported during sign-in.') : Effect.void,
      ),
      Effect.ignore,
    ),
  )
  return { rpc, initialized: yield* initialize(rpc) }
}, Effect.mapError(failed))

export const prepareSetupLaunch = Effect.fn('HarnessAuth.prepareSetupLaunch')(function* (launch: HarnessLaunch) {
  if (!launch.prepareSession) return launch
  const prepared = yield* launch.prepareSession.pipe(Effect.mapError(failed))
  return { ...launch, env: { ...launch.env, ...prepared } }
})
