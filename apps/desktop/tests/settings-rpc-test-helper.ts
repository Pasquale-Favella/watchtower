import { RpcInstrumentationLive } from '@watchtower/infrastructure/rpc/rpc-instrumentation'
import { ApplicationRpcGroup } from '@watchtower/shared/rpc/application'
import { ShellRpcGroup } from '@watchtower/shared/rpc/shell'
import * as Effect from 'effect/Effect'
import * as Layer from 'effect/Layer'
import * as Atom from 'effect/reactivity/Atom'
import * as AtomRpc from 'effect/reactivity/AtomRpc'
import * as RpcTest from 'effect/rpc/RpcTest'
import { analyticsHandlers, configHandlers } from 'watchtower-server/rpc/handlers'
import { lifecycleHandlers, lifecycleLayer } from 'watchtower-server/rpc/lifecycle'
import type { NativeRpcCapabilities } from 'watchtower-server/rpc/native-handlers'
import { nativeHandlers } from 'watchtower-server/rpc/native-handlers'
import { fakeDbWorker, type FakeDbWorkerRequest } from 'watchtower-server/testing/db-worker-fake'
import {
  unexpectedCheckoutInspectionHandlers,
  unexpectedHarnessHandlers,
  unexpectedLedgerHandlers,
  unexpectedShellRpcs,
  unexpectedSourceControlHandlers,
  unexpectedTerminalHandlers,
  unexpectedWorkspaceHandlers,
  unexpectedWorkspacePanelHandlers,
} from 'watchtower-server/testing/fixtures/unexpected-native-rpc'

import { type UpdateRpcCapabilities, updatesRpcHandlers } from '../src/platform/electron/main/rpc/updates-handlers.js'
import { ApplicationClient } from '../src/renderer/platform/lib/application-rpc.js'

const unexpected = () => Effect.die(new Error('Unexpected native operation in a settings RPC test'))

const defaultNativeCapabilities: NativeRpcCapabilities = {
  startScan: unexpected,
  isScanActive: unexpected,
  exportData: unexpected,
  getLedgerMcpStatus: unexpected,
  setLedgerMcpStartupMode: unexpected,
  getLedgerMcpConnection: unexpected,
  regenerateLedgerMcpToken: unexpected,
  getAppVersion: unexpected,
  dismissSkill: unexpected,
  saveSkill: unexpected,
}

/** Uses the actual application group and its worker/main handlers in settings atom tests. */
export function makeSettingsRpcTestClient(
  runtime: Atom.RegistryRuntimeFactory,
  request: FakeDbWorkerRequest,
  nativeOverrides: Partial<NativeRpcCapabilities & UpdateRpcCapabilities> = {},
  ledgerGeneration: Effect.Effect<number> = Effect.succeed(0),
  shellOverrides: { readonly openSettings?: () => Effect.Effect<boolean> } = {},
) {
  const lifecycle = lifecycleLayer({
    epoch: 'settings-test',
    readSnapshot: {
      scanStatus: () => Effect.succeed(undefined),
      scanActivity: () => Effect.succeed(undefined),
      currency: () => Effect.succeed(undefined),
      updater: () => Effect.succeed(undefined),
      harnesses: () => Effect.succeed(undefined),
    },
  })
  const handlers = Layer.mergeAll(
    unexpectedWorkspaceHandlers,
    unexpectedWorkspacePanelHandlers,
    unexpectedCheckoutInspectionHandlers,
    unexpectedSourceControlHandlers,
    unexpectedTerminalHandlers,
    unexpectedHarnessHandlers,
    unexpectedLedgerHandlers,
    ShellRpcGroup.toLayer({ ...unexpectedShellRpcs, 'shell:open-settings': shellOverrides.openSettings ?? unexpected }),
    Layer.merge(
      analyticsHandlers(),
      configHandlers(
        Effect.sync(() => 0),
        ledgerGeneration,
      ),
    ).pipe(Layer.provide(fakeDbWorker(request))),
    nativeHandlers({ ...defaultNativeCapabilities, ...nativeOverrides }),
    // The shell serves the updater; this client speaks to both processes' handlers at once.
    updatesRpcHandlers({
      getUpdateStatus: nativeOverrides.getUpdateStatus ?? unexpected,
      checkForUpdates: nativeOverrides.checkForUpdates ?? unexpected,
      downloadUpdate: nativeOverrides.downloadUpdate ?? unexpected,
      installUpdate: nativeOverrides.installUpdate ?? unexpected,
    }),
    lifecycleHandlers.pipe(Layer.provide(lifecycle)),
  )
  const client = AtomRpc.Service<object>()('test/SettingsApplicationRpc', {
    group: ApplicationRpcGroup,
    protocol: Layer.empty,
    runtime,
    makeEffect: RpcTest.makeClient(ApplicationRpcGroup, { flatten: true }).pipe(
      Effect.provide(Layer.merge(handlers, RpcInstrumentationLive)),
    ),
  })
  // The runtime type is nominal per service id; this test client uses the exact application group and handlers.
  return client as unknown as typeof ApplicationClient
}
