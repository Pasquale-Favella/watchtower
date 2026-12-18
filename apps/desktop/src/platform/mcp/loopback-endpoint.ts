import { randomBytes } from 'node:crypto'
import { createServer } from 'node:http'

import type { Server } from '@modelcontextprotocol/sdk/server/index.js'
import * as Effect from 'effect/Effect'
import type * as Scope from 'effect/Scope'

import { type AgentDriverFailure, InvalidDriverStateError } from '@watchtower/core/ports/agent-driver'
import { handleMcpHttpRequest } from '@/platform/mcp/http-server.js'

export interface LoopbackMcpEndpoint {
  readonly url: string
  readonly token: string
}

/**
 * One ephemeral, bearer-authenticated MCP endpoint on 127.0.0.1. A fresh MCP server answers each request and shares
 * the abort signal, so a released endpoint stops serving at once. The finalizer aborts, runs `release`, and closes
 * every connection.
 */
export const acquireLoopbackMcp = Effect.fn('acquireLoopbackMcp')(function* (options: {
  readonly createServer: (signal: AbortSignal) => Server
  readonly runRequest: (request: Effect.Effect<void>) => Promise<void>
  readonly release?: (() => Promise<void>) | undefined
}): Effect.fn.Return<LoopbackMcpEndpoint, AgentDriverFailure, Scope.Scope> {
  const token = randomBytes(32).toString('hex')
  const controller = new AbortController()
  const http = createServer((req, res) => {
    if (controller.signal.aborted) {
      res.writeHead(410).end()
      return
    }
    void options
      .runRequest(handleMcpHttpRequest(req, res, token, () => options.createServer(controller.signal)))
      .catch(() => res.destroy())
  })
  const close = Effect.gen(function* () {
    controller.abort()
    const release = options.release
    if (release) yield* Effect.promise(release)
  }).pipe(
    Effect.ensuring(
      Effect.callback<undefined>(resume => {
        http.close(() => resume(Effect.succeed(undefined)))
        http.closeAllConnections()
      }),
    ),
  )
  yield* Effect.acquireRelease(
    Effect.callback<undefined, AgentDriverFailure>(resume => {
      const failed = (error: Error) =>
        resume(Effect.fail(new InvalidDriverStateError({ operation: 'prepareSession', cause: error })))
      http.once('error', failed)
      http.listen(0, '127.0.0.1', () => {
        http.off('error', failed)
        resume(Effect.succeed(undefined))
      })
    }).pipe(Effect.onError(() => close)),
    () => close,
  )
  const address = http.address()
  if (!address || typeof address === 'string')
    return yield* new InvalidDriverStateError({ operation: 'prepareSession' })
  return { url: `http://127.0.0.1:${address.port}/mcp`, token }
})
