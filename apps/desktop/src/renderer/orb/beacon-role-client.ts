import { BeaconRpcGroup } from '@watchtower/shared/rpc/application'
import type * as Layer from 'effect/Layer'
import * as Atom from 'effect/reactivity/Atom'
import * as AtomRpc from 'effect/reactivity/AtomRpc'
import type * as RpcClient from 'effect/rpc/RpcClient'

import { RendererProtocolLayer } from '@/renderer/platform/lib/rpc-connection.js'
import { runtime } from '@/renderer/platform/renderer-runtime.js'

export function createBeaconRoleClient<E>(
  factory: Atom.RegistryRuntimeFactory,
  protocol: Layer.Layer<RpcClient.Protocol, E>,
) {
  class BeaconRoleRpc extends AtomRpc.Service<BeaconRoleRpc>()('watchtower/renderer/BeaconRoleRpc', {
    group: BeaconRpcGroup,
    protocol,
    runtime: factory,
  }) {}
  return BeaconRoleRpc
}

export const BeaconRoleClient = createBeaconRoleClient(runtime, RendererProtocolLayer)
