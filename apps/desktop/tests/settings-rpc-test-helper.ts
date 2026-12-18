import { ApplicationRpcGroup } from '@watchtower/shared/rpc/application'
import { ShellRpcGroup } from '@watchtower/shared/rpc/shell'
import * as Effect from 'effect/Effect'
import * as Layer from 'effect/Layer'
import * as Atom from 'effect/reactivity/Atom'
import * as AtomRpc from 'effect/reactivity/AtomRpc'
import * as RpcTest from 'effect/rpc/RpcTest'

import { analyticsHandlers, configHandlers } from '../src/platform/electron/main/rpc/handlers.js'
import { lifecycleHandlers, lifecycleLayer } from '../src/platform/electron/main/rpc/lifecycle.js'
import type { NativeRpcCapabilities } from '../src/platform/electron/main/rpc/native-handlers.js'
import { nativeHandlers } from '../src/platform/electron/main/rpc/native-handlers.js'
import { RpcInstrumentationLive } from '../src/platform/electron/main/rpc/rpc-instrumentation.js'
import { ApplicationClient } from '../src/renderer/platform/lib/application-rpc.js'
import { fakeDbWorker, type FakeDbWorkerRequest } from './db-worker-fake.js'
import {
  unexpectedCheckoutInspectionHandlers,
  unexpectedHarnessHandlers,
  unexpectedLedgerHandlers,
  unexpectedShellRpcs,
  unexpectedSourceControlHandlers,
  unexpectedTerminalHandlers,
  unexpectedWorkspaceHandlers,
  unexpectedWorkspacePanelHandlers,
} from './fixtures/unexpected-native-rpc.js'

const unexpected = () => Effect.die(new Error('Unexpected native operation in a settings RPC test'))

const defaultNativeCapabilities: NativeRpcCapabilities = {
  startScan: unexpected,
  isScanActive: unexpected,
  getUpdateStatus: unexpected,
  checkForUpdates: unexpected,
  downloadUpdate: unexpected,
  installUpdate: unexpected,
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
  nativeOverrides: Partial<NativeRpcCapabilities> = {},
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
