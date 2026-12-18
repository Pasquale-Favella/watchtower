import { HarnessMaintenanceRpcGroup } from '@watchtower/shared/rpc/harness-maintenance'
import * as Effect from 'effect/Effect'
import * as RpcTest from 'effect/rpc/RpcTest'
import { expect, it } from 'vitest'

import { makeMainRuntime } from '@/platform/electron/main/main-runtime.js'
import { harnessMaintenanceHandlers } from '@/platform/electron/main/rpc/harness-maintenance-handlers.js'

it('serves the maintenance list over RPC in the main runtime', async () => {
  const runtime = makeMainRuntime(
    { clientVersion: 'test', appPath: '/app', onHarnessChange: () => {} },
    { detect: async () => [] },
  )
  try {
    const rows = await runtime.runPromise(
      Effect.gen(function* () {
        const client = yield* RpcTest.makeClient(HarnessMaintenanceRpcGroup)
        return yield* client['harnessMaintenance:list']()
      }).pipe(Effect.provide(harnessMaintenanceHandlers()), Effect.scoped),
    )
    expect(rows).toEqual([])
  } finally {
    await runtime.dispose()
  }
})
