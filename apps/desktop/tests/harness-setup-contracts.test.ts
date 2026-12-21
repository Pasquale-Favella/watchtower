import { AcpRegistry, AcpRegistryError } from '@watchtower/infrastructure/agent-harnesses/acp-registry/index'
import { AcpRegistryRpcGroup, acpRegistryRpcMessages } from '@watchtower/shared/rpc/acp-registry'
import { acpRegistryAgentSchema, acpRegistrySearchInputSchema } from '@watchtower/shared/schemas/acp-registry'
import {
  harnessAuthInteractionSchema,
  harnessAuthStateSchema,
  idleHarnessAuthState,
} from '@watchtower/shared/schemas/harness-auth'
import { harnessInstallStateSchema, idleHarnessInstallState } from '@watchtower/shared/schemas/harness-install'
import * as Effect from 'effect/Effect'
import * as Layer from 'effect/Layer'
import { RpcTest } from 'effect/rpc'
import * as Schema from 'effect/Schema'
import { describe, expect, it } from 'vitest'

import { acpRegistryHandlers } from '../src/platform/electron/main/rpc/acp-registry-handlers.js'
import { makeWorld } from './acp-registry-fixtures.js'

describe('harness setup contracts', () => {
  it('accepts a registry agent with https links only', () => {
    const agent = {
      id: 'example-agent',
      name: 'Example',
      version: '1.2.3',
      description: 'An agent',
      authors: ['A'],
      license: 'MIT',
      website: 'https://example.com',
      repository: null,
      icon: null,
      distribution: 'npx',
      integrity: 'https-only',
    }
    expect(Schema.decodeUnknownSync(acpRegistryAgentSchema)(agent)).toEqual(agent)
    expect(() =>
      Schema.decodeUnknownSync(acpRegistryAgentSchema)({ ...agent, website: 'http://example.com' }),
    ).toThrow()
    expect(() => Schema.decodeUnknownSync(acpRegistryAgentSchema)({ ...agent, id: 'Bad Id' })).toThrow()
    expect(() => Schema.decodeUnknownSync(acpRegistrySearchInputSchema)({ query: 'x'.repeat(121) })).toThrow()
  })

  it('keeps sign-in pages on https and decodes the idle states', () => {
    expect(() =>
      Schema.decodeUnknownSync(harnessAuthInteractionSchema)({
        type: 'browser',
        id: 'i',
        url: 'javascript:alert(1)',
        requiresConsent: true,
        acceptsCallback: false,
      }),
    ).toThrow()
    expect(Schema.decodeUnknownSync(harnessAuthStateSchema)(idleHarnessAuthState('antigravity'))).toBeTruthy()
    expect(Schema.decodeUnknownSync(harnessInstallStateSchema)(idleHarnessInstallState('antigravity'))).toBeTruthy()
  })

  it('answers registry failures with fixed messages, never raw transport detail', async () => {
    const world = makeWorld({ route: () => 'network-error' })
    const error = await Effect.runPromise(
      Effect.scoped(
        Effect.gen(function* () {
          const registry = yield* RpcTest.makeClient(AcpRegistryRpcGroup)
          return yield* Effect.flip(registry['acpRegistry:search']({ query: '' }))
        }),
      ).pipe(Effect.provide(acpRegistryHandlers().pipe(Layer.provide(world.layer)))),
    )
    expect(error.code).toBe('fetch-failed')
    expect(error.message).toBe(acpRegistryRpcMessages['fetch-failed'])
    expect(error.message).not.toContain('offline')
  })

  it('refuses to remove an agent a provider still uses, with its own code and message', async () => {
    const unexpected = () => Effect.die('unexpected call')
    const registry = Layer.succeed(
      AcpRegistry,
      AcpRegistry.of({
        search: unexpected,
        prepare: unexpected,
        launch: unexpected,
        uninstall: () => Effect.fail(new AcpRegistryError({ reason: 'in-use', detail: 'acp-work uses alpha' })),
      }),
    )
    const error = await Effect.runPromise(
      Effect.scoped(
        Effect.gen(function* () {
          const client = yield* RpcTest.makeClient(AcpRegistryRpcGroup)
          return yield* Effect.flip(client['acpRegistry:uninstall']({ agentId: 'alpha' }))
        }),
      ).pipe(Effect.provide(acpRegistryHandlers().pipe(Layer.provide(registry)))),
    )
    expect(error.code).toBe('in-use')
    expect(error.message).toBe(acpRegistryRpcMessages['in-use'])
    expect(error.message).not.toContain('acp-work')
  })
})
