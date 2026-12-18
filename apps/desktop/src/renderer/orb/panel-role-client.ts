import { PanelRpcGroup } from '@watchtower/shared/rpc/application'
import type * as Layer from 'effect/Layer'
import * as Atom from 'effect/reactivity/Atom'
import * as AtomRpc from 'effect/reactivity/AtomRpc'
import type * as RpcClient from 'effect/rpc/RpcClient'

import { RendererProtocolLayer } from '@/renderer/platform/lib/rpc-connection.js'
import { runtime } from '@/renderer/platform/renderer-runtime.js'

export function createPanelRoleClient<E>(
  factory: Atom.RegistryRuntimeFactory,
  protocol: Layer.Layer<RpcClient.Protocol, E>,
) {
  class PanelRoleRpc extends AtomRpc.Service<PanelRoleRpc>()('watchtower/renderer/PanelRoleRpc', {
    group: PanelRpcGroup,
    protocol,
    runtime: factory,
  }) {}
  return PanelRoleRpc
}

export const PanelRoleClient = createPanelRoleClient(runtime, RendererProtocolLayer)
