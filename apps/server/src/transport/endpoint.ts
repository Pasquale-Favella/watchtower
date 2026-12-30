import { createServer } from 'node:http'

import * as NodeHttpServer from '@effect/platform-node/NodeHttpServer'
import { SERVER_CAPABILITIES_PATH, SERVER_RPC_PATH, SERVER_RPC_PROTOCOL } from '@watchtower/shared/rpc/host'
import type { RpcMessagePort } from '@watchtower/shared/rpc/port-protocol'
import { BROWSER_MACHINE_PARAMETER, SERVER_BROWSER_PATH } from '@watchtower/shared/rpc/web'
import * as Cause from 'effect/Cause'
import * as Deferred from 'effect/Deferred'
import * as Effect from 'effect/Effect'
import * as Fiber from 'effect/Fiber'
import * as FiberSet from 'effect/FiberSet'
import type * as FileSystem from 'effect/FileSystem'
import type { ServeError } from 'effect/http/HttpServerError'
import * as HttpServerRequest from 'effect/http/HttpServerRequest'
import * as HttpServerResponse from 'effect/http/HttpServerResponse'
import * as Option from 'effect/Option'
import type * as Path from 'effect/Path'
import type * as Scope from 'effect/Scope'

import type { PushNotifications } from '../notifications/push-notifications.js'
import { PairedBrowsers } from '../web/paired-browsers.js'
import { isSameOrigin, pairedBrowser, serveWebApp } from '../web/web-app.js'
import { socketMessagePort } from './socket-port.js'
import { roleForToken, type ServerConnectionRole, type ServerTokens } from './tokens.js'

/** The RPC protocol bounds a frame at 16 MiB; this leaves room for the JSON envelope. */
const MAX_PAYLOAD_BYTES = 32 * 1024 * 1024

export interface ServerEndpointOptions<R> {
  readonly tokens: ServerTokens
  /** 0 picks a free port. */
  readonly port: number
  readonly serve: (port: RpcMessagePort, role: ServerConnectionRole) => Effect.Effect<void, never, R>
  readonly attachHost: (port: RpcMessagePort) => Effect.Effect<void, never, R>
  /** Connects a window to another machine's server. */
  readonly serveMachine: (port: RpcMessagePort, host: string) => Effect.Effect<void, never, R>
  /** Stands in for the desktop shell when the client is a browser. */
  readonly serveBrowser: (port: RpcMessagePort, machine: string | null) => Effect.Effect<void, never, R>
  /** Absent when browsers are not served. */
  readonly webRoot: string | undefined
}

const MACHINE_PATH = /^\/machines\/([^/]+)\/rpc$/

const machineOf = (pathname: string): string | undefined => {
  const encoded = MACHINE_PATH.exec(pathname)?.[1]
  try {
    return encoded && decodeURIComponent(encoded)
  } catch {
    return undefined
  }
}

/** The fixed protocol name, then the connection's token. */
const offeredProtocols = (header: string | undefined): readonly string[] =>
  (header ?? '')
    .split(',')
    .map(value => value.trim())
    .filter(value => value.length > 0)

/** The client only sees the status or the close. */
const logFailure =
  (op: 'connection' | 'request') =>
  (cause: Cause.Cause<unknown>): Effect.Effect<void> =>
    // Closing the endpoint interrupts its connections: that is their normal end.
    Cause.hasInterruptsOnly(cause)
      ? Effect.void
      : Effect.logError('server.endpoint.failed', cause).pipe(
          Effect.annotateLogs({ event: 'server.endpoint.failed', op }),
        )

/**
 * Listens on 127.0.0.1 only. Each connection authenticates with the token it offers as its second
 * subprotocol. Returns the bound port.
 */
export const serveEndpoint = Effect.fnUntraced(function* <R>(
  options: ServerEndpointOptions<R>,
): Effect.fn.Return<
  number,
  ServeError,
  R | PairedBrowsers | PushNotifications | FileSystem.FileSystem | Path.Path | Scope.Scope
> {
  const server = yield* NodeHttpServer.make(() => createServer(), {
    host: '127.0.0.1',
    port: options.port,
    // Connections never end by themselves, so waiting for clients or a drain would deadlock the
    // close; the endpoint interrupts them instead (close code 1001).
    websocket: { maxPayload: MAX_PAYLOAD_BYTES, clientTracking: false },
    disablePreemptiveShutdown: true,
  })
  const serving = yield* Deferred.make<FiberSet.FiberSet>()
  const app = Effect.gen(function* () {
    const request = yield* HttpServerRequest.HttpServerRequest
    const { pathname, searchParams } = new URL(request.url, 'http://127.0.0.1')
    if (pathname === '/health') return HttpServerResponse.text('ok')
    const machine = machineOf(pathname)
    if (
      pathname !== SERVER_RPC_PATH &&
      pathname !== SERVER_CAPABILITIES_PATH &&
      pathname !== SERVER_BROWSER_PATH &&
      !machine
    )
      return yield* serveWebApp(options.webRoot, request, pathname)
    const [protocol, token] = offeredProtocols(request.headers['sec-websocket-protocol'])
    if (protocol !== SERVER_RPC_PROTOCOL) return HttpServerResponse.empty({ status: 400 })
    // A browser holds no token: its cookie names the browser, and it may only act as the app.
    const browser =
      token === undefined && options.webRoot !== undefined && isSameOrigin(request)
        ? Option.getOrUndefined(yield* pairedBrowser(request))
        : undefined
    const role = browser ? 'app' : roleForToken(options.tokens, token)
    if (
      !role ||
      (pathname === SERVER_CAPABILITIES_PATH && role !== 'host') ||
      (pathname === SERVER_BROWSER_PATH && !browser) ||
      (machine && role !== 'app')
    )
      return HttpServerResponse.empty({ status: 401 })
    const connections = yield* Deferred.await(serving)
    const socket = yield* request.upgrade
    // In the endpoint's set, so closing the endpoint interrupts it first.
    const connection = yield* FiberSet.run(
      connections,
      Effect.scoped(
        Effect.flatMap(socketMessagePort(socket), port => {
          const serve = () => {
            if (machine) return options.serveMachine(port, machine)
            if (pathname === SERVER_BROWSER_PATH)
              return options.serveBrowser(port, searchParams.get(BROWSER_MACHINE_PARAMETER))
            return pathname === SERVER_CAPABILITIES_PATH ? options.attachHost(port) : options.serve(port, role)
          }
          return browser
            ? Effect.raceFirst(
                serve(),
                Effect.flatMap(PairedBrowsers, browsers => browsers.removed(browser.id)),
              )
            : serve()
        }),
      ).pipe(Effect.tapCause(logFailure('connection')), Effect.ignoreCause),
    )
    yield* Fiber.await(connection)
    return HttpServerResponse.empty()
  }).pipe(
    Effect.tapCause(logFailure('request')),
    Effect.catchCause(() => Effect.succeed(HttpServerResponse.empty({ status: 500 }))),
  )
  yield* server.serve(app)
  // Made after serving, so its finalizer runs before the server's own, which waits for the open
  // request fibers.
  yield* Deferred.succeed(serving, yield* FiberSet.make())
  const address = server.address
  return address._tag === 'UnixPathAddress' ? options.port : address.port
})
