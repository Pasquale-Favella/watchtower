import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import { HarnessLaunchers } from '@watchtower/core/ports/harness-launchers'
import {
  ACP_LAUNCH_MESSAGES,
  ACP_REGISTRY_INDEX_URL,
} from '@watchtower/infrastructure/agent-harnesses/acp-registry/index'
import { HarnessSetupActivity } from '@watchtower/infrastructure/agent-harnesses/harness-auth/activity'
import { AcpRegistryRpcGroup } from '@watchtower/shared/rpc/acp-registry'
import { HarnessAuthRpcGroup } from '@watchtower/shared/rpc/harness-auth'
import { HarnessInstallRpcGroup } from '@watchtower/shared/rpc/harness-install'
import * as Effect from 'effect/Effect'
import * as Layer from 'effect/Layer'
import * as RpcTest from 'effect/rpc/RpcTest'
import { afterEach, describe, expect, it } from 'vitest'

import { makeMainRuntime } from '../src/platform/electron/main/main-runtime.js'
import { acpRegistryHandlers } from '../src/platform/electron/main/rpc/acp-registry-handlers.js'
import { harnessAuthHandlers } from '../src/platform/electron/main/rpc/harness-auth-handlers.js'
import { harnessInstallHandlers } from '../src/platform/electron/main/rpc/harness-install-handlers.js'
import { makeFakeHttp } from './acp-registry-fixtures.js'

const INDEX = {
  version: '1',
  agents: [
    {
      id: 'beta',
      name: 'Beta Coder',
      version: '1.2.0',
      description: 'An agent for code',
      distribution: { npx: { package: '@scope/beta-acp@1.2.0', args: ['--acp'] } },
    },
  ],
}

const userDataDirs: string[] = []
afterEach(() => {
  for (const dir of userDataDirs.splice(0)) rmSync(dir, { recursive: true, force: true })
})

function fixture() {
  const userDataDir = mkdtempSync(join(tmpdir(), 'watchtower-acp-wiring-'))
  userDataDirs.push(userDataDir)
  const http = makeFakeHttp({ [ACP_REGISTRY_INDEX_URL]: () => ({ body: JSON.stringify(INDEX) }) })
  const runtime = makeMainRuntime(
    {
      clientVersion: 'test',
      appPath: join(process.cwd(), 'not-an-app'),
      onHarnessChange: () => {},
      acpRegistryUserDataDir: userDataDir,
      harnessUserDataDir: userDataDir,
    },
    {
      readPath: () => '',
      probe: () => Effect.succeed({ status: 'ready', auth: { status: 'unknown' } }),
      httpClient: http.layer,
    },
  )
  return { runtime, http }
}

describe('main runtime ACP Registry wiring', () => {
  it('serves acpRegistry:search from the composed registry', async () => {
    const { runtime, http } = fixture()
    try {
      const result = await runtime.runPromise(
        Effect.scoped(
          Effect.gen(function* () {
            const client = yield* RpcTest.makeClient(AcpRegistryRpcGroup)
            return yield* client['acpRegistry:search']({ query: 'beta' })
          }).pipe(Effect.provide(acpRegistryHandlers())),
        ),
      )
      expect(result.agents.map(agent => agent.id)).toEqual(['beta'])
      expect(http.calls).toEqual([ACP_REGISTRY_INDEX_URL])
    } finally {
      await runtime.dispose()
    }
  })

  it('resolves acp-registry launches through the registry and leaves Antigravity unavailable', async () => {
    const { runtime } = fixture()
    try {
      const outcome = await runtime.runPromise(
        Effect.gen(function* () {
          const launchers = yield* HarnessLaunchers
          const input = {
            instanceId: 'agent',
            instance: { driver: 'acp-registry' as const },
            environment: {},
            secrets: {},
          }
          return {
            acp: yield* Effect.flip(launchers.acpRegistry(input)),
            antigravity: yield* Effect.flip(
              launchers.antigravity({ ...input, instance: { driver: 'antigravity' as const } }),
            ),
          }
        }),
      )
      expect(outcome.acp.message).toBe(ACP_LAUNCH_MESSAGES.notConfigured)
      expect(outcome.antigravity.message).toBe('Antigravity is not available in this build.')
    } finally {
      await runtime.dispose()
    }
  })

  it('resolves the install and sign-in handlers over the composed services and shares one setup activity', async () => {
    const { runtime } = fixture()
    try {
      const outcome = await runtime.runPromise(
        Effect.scoped(
          Effect.gen(function* () {
            const install = yield* RpcTest.makeClient(HarnessInstallRpcGroup)
            const auth = yield* RpcTest.makeClient(HarnessAuthRpcGroup)
            const activity = yield* HarnessSetupActivity
            const installState = yield* install['harnessInstall:state']({ driver: 'antigravity' })
            const authState = yield* auth['harnessAuth:state']({ instanceId: 'antigravity' })
            const release = activity.acquireMaintenance()
            release?.()
            yield* activity.trackSession('antigravity', 'antigravity', Effect.void)
            return { installState, authState, free: release !== undefined, busy: activity.acquireMaintenance() }
          }).pipe(Effect.provide(Layer.merge(harnessInstallHandlers(), harnessAuthHandlers()))),
        ),
      )
      expect(outcome.installState.driver).toBe('antigravity')
      expect(outcome.authState.instanceId).toBe('antigravity')
      expect(outcome.free).toBe(true)
      expect(outcome.busy).toBeUndefined()
    } finally {
      await runtime.dispose()
    }
  })
})
