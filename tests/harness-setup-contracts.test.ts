import * as Effect from 'effect/Effect'
import * as Layer from 'effect/Layer'
import { RpcTest } from 'effect/rpc'
import * as Schema from 'effect/Schema'
import { describe, expect, it } from 'vitest'

import { acpRegistryHandlers } from '../src/platform/electron/main/rpc/acp-registry-handlers.js'
import { harnessAuthHandlers } from '../src/platform/electron/main/rpc/harness-auth-handlers.js'
import { harnessInstallHandlers } from '../src/platform/electron/main/rpc/harness-install-handlers.js'
import { AcpRegistryRpcGroup } from '../src/shared/rpc/acp-registry.js'
import { HarnessAuthRpcGroup } from '../src/shared/rpc/harness-auth.js'
import { HarnessInstallRpcGroup } from '../src/shared/rpc/harness-install.js'
import { acpRegistryAgentSchema, acpRegistrySearchInputSchema } from '../src/shared/schemas/acp-registry.js'
import {
  harnessAuthInteractionSchema,
  harnessAuthStateSchema,
  idleHarnessAuthState,
} from '../src/shared/schemas/harness-auth.js'
import { harnessInstallStateSchema, idleHarnessInstallState } from '../src/shared/schemas/harness-install.js'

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

  it('answers every placeholder call with a fixed unavailable error', async () => {
    const outcome = await Effect.runPromise(
      Effect.scoped(
        Effect.gen(function* () {
          const registry = yield* RpcTest.makeClient(AcpRegistryRpcGroup)
          const install = yield* RpcTest.makeClient(HarnessInstallRpcGroup)
          const auth = yield* RpcTest.makeClient(HarnessAuthRpcGroup)
          return yield* Effect.all([
            Effect.flip(registry['acpRegistry:search']({ query: '' })),
            Effect.flip(install['harnessInstall:start']({ driver: 'antigravity' })),
            Effect.flip(auth['harnessAuth:state']({ instanceId: 'antigravity' })),
          ])
        }),
      ).pipe(Effect.provide(Layer.mergeAll(acpRegistryHandlers(), harnessInstallHandlers(), harnessAuthHandlers()))),
    )
    expect(outcome.map(error => error.code)).toEqual(['unavailable', 'unavailable', 'unavailable'])
    expect(outcome.map(error => error.message)).toEqual([
      'The ACP Registry is unavailable.',
      'Managed installs are unavailable.',
      'Sign-in is unavailable.',
    ])
  })
})
