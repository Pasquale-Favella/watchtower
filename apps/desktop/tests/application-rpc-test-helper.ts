import { RpcInstrumentationLive } from '@watchtower/infrastructure/rpc/rpc-instrumentation'
import { ApplicationRpcGroup } from '@watchtower/shared/rpc/application'
import type { OverviewScope } from '@watchtower/shared/schemas/overview'
import type { SkillsThresholds } from '@watchtower/shared/schemas/skills'
import * as Effect from 'effect/Effect'
import * as Layer from 'effect/Layer'
import * as Atom from 'effect/reactivity/Atom'
import * as AtomRpc from 'effect/reactivity/AtomRpc'
import * as RpcTest from 'effect/rpc/RpcTest'
import { analyticsHandlers, configHandlers } from 'watchtower-server/rpc/handlers'
import { lifecycleHandlers, lifecycleLayer } from 'watchtower-server/rpc/lifecycle'
import { nativeHandlers, type NativeRpcCapabilities } from 'watchtower-server/rpc/native-handlers'
import { fakeDbWorker, type FakeDbWorkerRequest } from 'watchtower-server/testing/db-worker-fake'
import {
  unexpectedCheckoutInspectionHandlers,
  unexpectedHarnessHandlers,
  unexpectedLedgerHandlers,
  unexpectedShellHandlers,
  unexpectedSourceControlHandlers,
  unexpectedTerminalHandlers,
  unexpectedWorkspaceHandlers,
  unexpectedWorkspacePanelHandlers,
} from 'watchtower-server/testing/fixtures/unexpected-native-rpc'

import { type UpdateRpcCapabilities, updatesRpcHandlers } from '../src/platform/electron/main/rpc/updates-handlers.js'
import { ApplicationClient } from '../src/renderer/platform/lib/application-rpc.js'

export interface ApplicationRpcTestOverrides {
  readonly skills?: (scope: OverviewScope, thresholds?: SkillsThresholds) => Promise<unknown>
  readonly workerRequest?: FakeDbWorkerRequest
}

/** Uses the generated application group and real RPC handlers for renderer tests. */
export function makeApplicationRpcTestClient(
  runtime: Atom.RegistryRuntimeFactory,
  overrides: ApplicationRpcTestOverrides = {},
) {
  const nativeCapabilities: NativeRpcCapabilities = {
    startScan: () => Effect.die(new Error('Unexpected scan request')),
    isScanActive: () => Effect.die(new Error('Unexpected scan request')),
    exportData: () => Effect.die(new Error('Unexpected export request')),
    getLedgerMcpStatus: () => Effect.die(new Error('Unexpected MCP request')),
    setLedgerMcpStartupMode: () => Effect.die(new Error('Unexpected MCP request')),
    getLedgerMcpConnection: () => Effect.die(new Error('Unexpected MCP request')),
    regenerateLedgerMcpToken: () => Effect.die(new Error('Unexpected MCP request')),
    getAppVersion: () => Effect.die(new Error('Unexpected version request')),
    dismissSkill: () => Effect.die(new Error('Unexpected skill request')),
    saveSkill: () => Effect.die(new Error('Unexpected skill request')),
  }
  const workerRequest: FakeDbWorkerRequest =
    overrides.workerRequest ??
    (async (operation: string, payload: unknown) => {
      if (operation === 'skills:view') {
        const { scope, thresholds } = payload as { scope: OverviewScope; thresholds?: SkillsThresholds }
        return overrides.skills?.(scope, thresholds) ?? null
      }
      if (operation === 'settings:info') return { dataDir: '', dbSize: 0, dataDirSize: 0, cacheDir: '', cacheSize: 0 }
      if (operation === 'settings:clear') return { dataDir: '', dbSize: 0, dataDirSize: 0, cacheDir: '', cacheSize: 0 }
      if (operation === 'store:status') return { scanned: false }
      if (operation === 'currency:get') return { code: 'USD', symbol: '$', rate: 1 }
      if (operation === 'cadence:get') return 'daily'
      if (operation === 'currency:list') return []
      if (operation === 'pricing:refresh') return { ok: true }
      throw new Error(`Unexpected worker operation: ${operation}`)
    })
  const lifecycle = lifecycleLayer({
    epoch: 'application-test',
    readSnapshot: {
      scanStatus: () => Effect.succeed({ scanned: false }),
      scanActivity: () => Effect.succeed({ scanning: false, progress: null, error: null }),
      currency: () => Effect.succeed({ code: 'USD', symbol: '$', rate: 1 }),
      updater: () => Effect.die(new Error('Unexpected updater snapshot')),
      harnesses: () => Effect.die(new Error('Unexpected harness snapshot')),
    },
  })
  const handlers = Layer.mergeAll(
    unexpectedShellHandlers,
    unexpectedWorkspaceHandlers,
    unexpectedWorkspacePanelHandlers,
    unexpectedCheckoutInspectionHandlers,
    unexpectedSourceControlHandlers,
    unexpectedTerminalHandlers,
    unexpectedHarnessHandlers,
    unexpectedLedgerHandlers,
    Layer.merge(analyticsHandlers(), configHandlers(Effect.succeed(0))).pipe(
      Layer.provide(fakeDbWorker(workerRequest)),
    ),
    nativeHandlers(nativeCapabilities),
    updatesRpcHandlers({
      getUpdateStatus: () => Effect.die(new Error('Unexpected updater request')),
      checkForUpdates: () => Effect.die(new Error('Unexpected updater request')),
      downloadUpdate: () => Effect.die(new Error('Unexpected updater request')),
      installUpdate: () => Effect.die(new Error('Unexpected updater request')),
    }),
    lifecycleHandlers.pipe(Layer.provide(lifecycle)),
  )
  const service = AtomRpc.Service<object>()('test/ApplicationRpc', {
    group: ApplicationRpcGroup,
    protocol: Layer.empty,
    runtime,
    makeEffect: RpcTest.makeClient(ApplicationRpcGroup, { flatten: true }).pipe(
      Effect.provide(Layer.merge(handlers, RpcInstrumentationLive)),
    ),
  })
  return service as unknown as typeof ApplicationClient
}
