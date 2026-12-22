import type { RpcBridge } from '@watchtower/shared/rpc/bridge'
import { reconnectingRendererProtocolLayer } from '@watchtower/shared/rpc/reconnecting-protocol'

const unavailableConnection = { _tag: 'Failed', code: 'unavailable' } as const
const requiredBridge = (): RpcBridge => {
  const bridge = globalThis.window?.api?.rpcV1
  if (!bridge) throw new Error('RPC bridge unavailable')
  return bridge
}

/** Resolved when the window's connection starts, not at module load. */
const rendererBridge: RpcBridge = {
  connect: () => {
    try {
      return globalThis.window?.api?.rpcV1.connect() ?? Promise.resolve(unavailableConnection)
    } catch {
      return Promise.resolve(unavailableConnection)
    }
  },
  send: (frame, generation) => {
    try {
      return requiredBridge().send(frame, generation)
    } catch {
      return Promise.reject(new Error('RPC bridge unavailable'))
    }
  },
  onMessage: (listener, generation) => requiredBridge().onMessage(listener, generation),
  onClose: (listener, generation) => requiredBridge().onClose(listener, generation),
  disconnect: generation => {
    try {
      globalThis.window?.api?.rpcV1.disconnect(generation)
    } catch {
      // the preload capability may be absent or already disposed
    }
  },
}

/** Shared by the role-specific client and the connection observer. */
export const RendererProtocolLayer = reconnectingRendererProtocolLayer(rendererBridge)
