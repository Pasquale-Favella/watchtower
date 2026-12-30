import { Client } from '@modelcontextprotocol/sdk/client/index.js'
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js'
import type { DirectorService } from '@watchtower/core/application/commands/director-service'
import { DIRECTOR_TOOLS } from '@watchtower/infrastructure/agent-harnesses/director-instructions'
import { DirectorError } from '@watchtower/shared/schemas/director'
import { describe, expect, it } from '@watchtower/test-support/effect'
import * as Effect from 'effect/Effect'
import * as FiberSet from 'effect/FiberSet'

import { acquireDirectorMcp } from '../src/director/director-mcp.js'

const caller = {
  projectId: 'workspace-director-project',
  taskId: 't-1',
  conversationId: 'c-1',
  runId: 'r-1',
  accessMode: 'approval-required',
} as never

const connect = (director: Partial<DirectorService['Service']>) =>
  Effect.gen(function* () {
    const run = yield* FiberSet.makeRuntimePromise()
    const endpoint = yield* acquireDirectorMcp({
      caller,
      director: director as DirectorService['Service'],
      run,
    })
    const client = new Client({ name: 'watchtower-director-test', version: '1.0.0' })
    yield* Effect.acquireRelease(
      Effect.promise(() =>
        client.connect(
          new StreamableHTTPClientTransport(new URL(endpoint.url), {
            requestInit: { headers: { Authorization: `Bearer ${endpoint.token}` } },
          }),
        ),
      ),
      () => Effect.promise(() => client.close()),
    )
    return client
  })

const textOf = (result: unknown) =>
  JSON.parse((result as { content: ReadonlyArray<{ text: string }> }).content[0]!.text) as unknown

describe('watchtower-director endpoint', () => {
  it.live('advertises exactly the tools the harnesses are told about', () =>
    Effect.scoped(
      Effect.gen(function* () {
        const client = yield* connect({})
        const { tools } = yield* Effect.promise(() => client.listTools())
        expect(tools.map(tool => tool.name)).toEqual([...DIRECTOR_TOOLS])
        const propose = tools.find(tool => tool.name === 'director_propose')
        expect(propose?.inputSchema).toMatchObject({ type: 'object', required: ['chat', 'outcome', 'reason'] })
      }),
    ),
  )

  it.live('returns typed errors, and none of the detail of an unknown one', () =>
    Effect.scoped(
      Effect.gen(function* () {
        const client = yield* connect({
          toolSend: () => Effect.fail(new DirectorError({ code: 'order-required', message: 'Only the user.' })),
          toolChats: () => Effect.die(new Error('secret path')),
        })
        const call = (name: string, args: Record<string, unknown>) =>
          Effect.promise(() => client.callTool({ name, arguments: args }))
        const refused = yield* call('director_send', { chat: 't-2', message: 'Go on.' })
        expect(refused.isError).toBe(true)
        expect(textOf(refused)).toEqual({ code: 'order-required', message: 'Only the user.' })
        expect(textOf(yield* call('director_chats', {}))).toMatchObject({ code: 'unavailable' })
        // A message outcome without its message.
        expect(
          textOf(yield* call('director_propose', { chat: 't-2', outcome: 'message', reason: 'Why.' })),
        ).toMatchObject({ code: 'invalid-request' })
      }),
    ),
  )
})
