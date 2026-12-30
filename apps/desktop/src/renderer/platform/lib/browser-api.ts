import type { RpcConnectionResult } from '@watchtower/shared/rpc/bridge'
import { machineRpcPath, SERVER_RPC_PATH, SERVER_RPC_PROTOCOL } from '@watchtower/shared/rpc/host'
import { createServerRoutedBridge, type DesktopRpcBridge, type ServerSocket } from '@watchtower/shared/rpc/server-route'
import { BROWSER_MACHINE_PARAMETER, SERVER_BROWSER_PATH } from '@watchtower/shared/rpc/web'

import { storedWindowMachine } from './window-machine.js'

const socketUrl = (path: string): string => `${window.location.origin.replace(/^http/, 'ws')}${path}`
/** The cookie names this browser, so no token is offered. */
const openSocket = (url: string): ServerSocket => new WebSocket(url, [SERVER_RPC_PROTOCOL])

/** A browser that was removed is sent back to the pairing page. */
async function leaveIfRemoved(): Promise<void> {
  try {
    const response = await fetch('/index.html', { method: 'HEAD', cache: 'no-store' })
    if (response.status === 401) window.location.reload()
  } catch {
    // Offline: the connection is tried again.
  }
}

/** The server's stand-in for the desktop shell, over its own socket (ADR 0069). */
function createBrowserShellBridge(): DesktopRpcBridge {
  let generation = 0
  let socket: ServerSocket | undefined
  const messageListeners = new Set<(frame: unknown) => void>()
  const closeListeners = new Set<() => void>()
  const close = (): void => {
    const current = socket
    if (!current) return
    socket = undefined
    current.close(1000)
    messageListeners.clear()
    const listeners = [...closeListeners]
    closeListeners.clear()
    for (const listener of listeners) listener()
  }
  return {
    connect: () => {
      close()
      const machine = storedWindowMachine()
      const query = machine === null ? '' : `?${new URLSearchParams({ [BROWSER_MACHINE_PARAMETER]: machine })}`
      const next = openSocket(socketUrl(`${SERVER_BROWSER_PATH}${query}`))
      return new Promise(resolve => {
        const fail = (): void => {
          const failed: RpcConnectionResult = { _tag: 'Failed', code: 'unavailable' }
          resolve(failed)
          if (socket === next) close()
        }
        next.addEventListener('open', () => {
          socket = next
          generation += 1
          resolve({
            _tag: 'Connected',
            generation,
            role: 'app',
            server: { url: socketUrl(machine === null ? SERVER_RPC_PATH : machineRpcPath(machine)), token: '' },
          })
        })
        next.addEventListener('message', event => {
          for (const listener of [...messageListeners]) listener(event.data)
        })
        next.addEventListener('error', () => void leaveIfRemoved())
        next.addEventListener('close', fail)
      })
    },
    send: frame => {
      if (!socket) return Promise.reject(new Error('RPC connection unavailable'))
      socket.send(frame)
      return Promise.resolve()
    },
    onMessage: listener => {
      messageListeners.add(listener)
      return () => {
        messageListeners.delete(listener)
      }
    },
    onClose: listener => {
      if (!socket) {
        listener()
        return () => undefined
      }
      closeListeners.add(listener)
      return () => {
        closeListeners.delete(listener)
      }
    },
    disconnect: closing => {
      if (closing === generation) close()
    },
  }
}

const BROWSER_PLATFORM = 'web'

/** False in the desktop app. */
export const isBrowser = (): boolean => window.api?.platform === BROWSER_PLATFORM

/** In the desktop app the preload already provided the API. */
export function installBrowserApi(): void {
  if (window.api) return
  window.api = {
    rpcV1: createServerRoutedBridge(createBrowserShellBridge(), openSocket),
    versions: { electron: '', chrome: '', node: '' },
    platform: BROWSER_PLATFORM,
  }
}
