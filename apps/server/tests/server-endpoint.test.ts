import { SERVER_RPC_PROTOCOL } from '@watchtower/shared/rpc/host'
import { describe, expect, it } from '@watchtower/test-support/effect'
import * as Deferred from 'effect/Deferred'
import * as Effect from 'effect/Effect'
import * as Exit from 'effect/Exit'
import * as Scope from 'effect/Scope'

import { serveEndpoint } from '../src/transport/endpoint.js'
import type { ServerConnectionRole } from '../src/transport/tokens.js'

const tokens = { app: 'app-token', panel: 'panel-token', beacon: 'beacon-token', host: 'host-token' }

/** Opens a socket and settles with whether the server accepted it. */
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
    }).pipe(Effect.scoped),
  )

  it.live('listens on loopback and answers its health check', () =>
    Effect.gen(function* () {
      const port = yield* serveEndpoint({ tokens, port: 0, serve: () => Effect.void, attachHost: () => Effect.void })
      const response = yield* Effect.promise(() => fetch(`http://127.0.0.1:${port}/health`))
      expect(yield* Effect.promise(() => response.text())).toBe('ok')
    }).pipe(Effect.scoped),
  )

  it.live('closes open connections at once when the endpoint closes', () =>
    Effect.gen(function* () {
      const scope = yield* Scope.make()
      const port = yield* serveEndpoint({
        tokens,
        port: 0,
        serve: () => Effect.never,
        attachHost: () => Effect.never,
      }).pipe(Scope.provide(scope))
      const closed = yield* Deferred.make<number>()
      const socket = new WebSocket(`ws://127.0.0.1:${port}/rpc`, [SERVER_RPC_PROTOCOL, tokens.app])
      socket.addEventListener('close', event => Deferred.doneUnsafe(closed, Exit.succeed(event.code)))
      yield* Effect.callback<undefined>(resume => {
        socket.addEventListener('open', () => resume(Effect.succeed(undefined)))
      })
      const started = performance.now()
      yield* Scope.close(scope, Exit.void)
      expect(yield* Deferred.await(closed)).toBe(1001)
      expect(performance.now() - started).toBeLessThan(2000)
    }),
  )
})
