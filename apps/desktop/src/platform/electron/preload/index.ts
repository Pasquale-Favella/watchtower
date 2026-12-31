import { createServerRoutedBridge } from '@watchtower/shared/rpc/server-route'
import { contextBridge, ipcRenderer } from 'electron'

import { createRpcBridge } from '@/platform/electron/preload/rpc.js'

const rpcOwner = createRpcBridge(ipcRenderer)
// Each request goes to the shell or the Watchtower server, whichever serves it (ADR 0060).
const rpcBridge = createServerRoutedBridge(rpcOwner.bridge, (url, protocols) => new WebSocket(url, [...protocols]))
const preloadWindow = globalThis as typeof globalThis & {
  addEventListener(type: 'unload', listener: () => void, options: { once: boolean }): void
}
preloadWindow.addEventListener('unload', rpcOwner.dispose, { once: true })

/** Only the RPC transport and immutable runtime metadata cross the isolated world. */
const api = {
  rpcV1: rpcBridge,
  versions: { electron: process.versions.electron, chrome: process.versions.chrome, node: process.versions.node },
  platform: process.platform as NodeJS.Platform | 'web',
}
contextBridge.exposeInMainWorld('api', api)
export type Api = typeof api
