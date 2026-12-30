import { NodeServices } from '@effect/platform-node'
import { SERVER_RPC_PROTOCOL } from '@watchtower/shared/rpc/host'
import { serverProtocolLayer } from '@watchtower/shared/rpc/port-protocol'
import { describe, expect, it } from '@watchtower/test-support/effect'
import * as Deferred from 'effect/Deferred'
import * as Effect from 'effect/Effect'
import * as Exit from 'effect/Exit'
import * as FetchHttpClient from 'effect/http/FetchHttpClient'
import * as Layer from 'effect/Layer'
import * as Rpc from 'effect/rpc/Rpc'
import * as RpcGroup from 'effect/rpc/RpcGroup'
import * as RpcServer from 'effect/rpc/RpcServer'
import * as Schema from 'effect/Schema'
import * as Scope from 'effect/Scope'

import { PushNotificationsLive } from '../src/notifications/push-notifications.js'
import { serveEndpoint } from '../src/transport/endpoint.js'
import type { ServerConnectionRole } from '../src/transport/tokens.js'
import { PairedBrowsersLive } from '../src/web/paired-browsers.js'

const tokens = { app: 'app-token', panel: 'panel-token', beacon: 'beacon-token', host: 'host-token' }

/** Nothing here pairs a browser, so the file is never written. */
const dependencies = PushNotificationsLive('notifications-unused.json').pipe(
  Layer.provideMerge(PairedBrowsersLive('browsers-unused.json')),
  Layer.provideMerge(Layer.merge(NodeServices.layer, FetchHttpClient.layer)),
)

const attempt = (port: number, path: string, protocols: readonly string[]) =>
  Effect.callback<boolean>(resume => {
    const socket = new WebSocket(`ws://127.0.0.1:${port}${path}`, [...protocols])
    socket.addEventListener('open', () => {
      socket.close()
      resume(Effect.succeed(true))
    })
    socket.addEventListener('error', () => resume(Effect.succeed(false)))
    return Effect.sync(() => socket.close())
  })

describe('the server endpoint (ADR 0060)', () => {
  it.live('accepts each role on its own path with its own token, and nothing else', () =>
    Effect.gen(function* () {
      const roles: ServerConnectionRole[] = []
      const hosts = yield* Deferred.make<boolean>()
      const port = yield* serveEndpoint({
        tokens,
        port: 0,
        serve: (_port, role) => Effect.sync(() => roles.push(role)),
        attachHost: () => Deferred.succeed(hosts, true).pipe(Effect.asVoid),
        serveMachine: () => Effect.void,
        serveBrowser: () => Effect.void,
        webRoot: undefined,
      })
      expect(yield* attempt(port, '/rpc', [SERVER_RPC_PROTOCOL, tokens.app])).toBe(true)
      expect(yield* attempt(port, '/rpc', [SERVER_RPC_PROTOCOL, tokens.panel])).toBe(true)
      expect(yield* attempt(port, '/capabilities', [SERVER_RPC_PROTOCOL, tokens.host])).toBe(true)
      expect(yield* Deferred.await(hosts)).toBe(true)

      expect(yield* attempt(port, '/rpc', [SERVER_RPC_PROTOCOL, 'not-a-token'])).toBe(false)
      expect(yield* attempt(port, '/rpc', [SERVER_RPC_PROTOCOL])).toBe(false)
      expect(yield* attempt(port, '/rpc', ['other.protocol', tokens.app])).toBe(false)
      expect(yield* attempt(port, '/capabilities', [SERVER_RPC_PROTOCOL, tokens.app])).toBe(false)
      expect(yield* attempt(port, '/elsewhere', [SERVER_RPC_PROTOCOL, tokens.app])).toBe(false)
      expect(roles.sort()).toEqual(['app', 'panel'])
    }).pipe(Effect.scoped, Effect.provide(dependencies)),
  )

  it.live('listens on loopback and answers its health check', () =>
    Effect.gen(function* () {
      const port = yield* serveEndpoint({
        tokens,
        port: 0,
        serve: () => Effect.void,
        attachHost: () => Effect.void,
        serveMachine: () => Effect.void,
        serveBrowser: () => Effect.void,
        webRoot: undefined,
      })
      const response = yield* Effect.promise(() => fetch(`http://127.0.0.1:${port}/health`))
      expect(yield* Effect.promise(() => response.text())).toBe('ok')
    }).pipe(Effect.scoped, Effect.provide(dependencies)),
  )

  it.live('keeps a connection whose client replaces many queries in one burst', () =>
    Effect.gen(function* () {
      const queries = RpcGroup.make(Rpc.make('View'), Rpc.make('Last', { success: Schema.String }))
      const handlers = queries.toLayer({ View: () => Effect.never, Last: () => Effect.succeed('answered') })
      const port = yield* serveEndpoint({
        tokens,
        port: 0,
        serve: connection =>
          Layer.launch(
            RpcServer.layer(queries).pipe(Layer.provide(handlers), Layer.provide(serverProtocolLayer(connection))),
          ),
        attachHost: () => Effect.void,
        serveMachine: () => Effect.void,
        serveBrowser: () => Effect.void,
        webRoot: undefined,
      })
      const outcome = yield* Effect.callback<string>(resume => {
        const socket = new WebSocket(`ws://127.0.0.1:${port}/rpc`, [SERVER_RPC_PROTOCOL, tokens.app])
        const request = (id: string, tag: string) =>
          socket.send(JSON.stringify({ _tag: 'Request', id, tag, payload: null, headers: [] }))
        socket.addEventListener('close', () => resume(Effect.succeed('closed')))
        socket.addEventListener('message', event => {
          const frame = JSON.parse(String(event.data))
          if (frame.requestId === 'last') resume(Effect.succeed(frame.exit.value))
        })
        socket.addEventListener('open', () => {
          for (let change = 0; change < 50; change++) {
            for (let view = 0; view < 9; view++) {
              if (change > 0) socket.send(JSON.stringify({ _tag: 'Interrupt', requestId: `${change - 1}-${view}` }))
              request(`${change}-${view}`, 'View')
            }
          }
          request('last', 'Last')
        })
        return Effect.sync(() => socket.close())
      })
      expect(outcome).toBe('answered')
    }).pipe(Effect.scoped, Effect.provide(dependencies)),
  )

  it.live('interrupts open connections when the endpoint closes', () =>
    Effect.gen(function* () {
      const scope = yield* Scope.make()
      const port = yield* serveEndpoint({
        tokens,
        port: 0,
        serve: () => Effect.never,
        attachHost: () => Effect.never,
        serveMachine: () => Effect.void,
        serveBrowser: () => Effect.void,
        webRoot: undefined,
      }).pipe(Scope.provide(scope))
      const closed = yield* Deferred.make<number>()
      const socket = new WebSocket(`ws://127.0.0.1:${port}/rpc`, [SERVER_RPC_PROTOCOL, tokens.app])
      socket.addEventListener('close', event => Deferred.doneUnsafe(closed, Exit.succeed(event.code)))
      yield* Effect.callback<undefined>(resume => {
        socket.addEventListener('open', () => resume(Effect.succeed(undefined)))
      })
      yield* Scope.close(scope, Exit.void)
      // Closing returns only because the connections were interrupted: they never end by
      // themselves.
      expect(yield* Deferred.await(closed)).toBe(1001)
    }).pipe(Effect.provide(dependencies)),
  )
})
