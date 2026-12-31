import type { RpcConnectionResult } from '@watchtower/shared/rpc/bridge'
import { machineRpcPath, SERVER_RPC_PATH, SERVER_RPC_PROTOCOL } from '@watchtower/shared/rpc/host'
import { createServerRoutedBridge, type DesktopRpcBridge } from '@watchtower/shared/rpc/server-route'
import {
  BROWSER_KEY_HEADER,
  BROWSER_KEY_STORAGE,
  BROWSER_MACHINE_PARAMETER,
  PAIR_PATH,
  SERVER_BROWSER_PATH,
} from '@watchtower/shared/rpc/web'
import { PUSH_PATH } from '@watchtower/shared/schemas/push'

import { storedWindowMachine } from './window-machine.js'

const socketUrl = (path: string): string => `${window.location.origin.replace(/^http/, 'ws')}${path}`
const OPEN_TIMEOUT_MS = 10_000
const ANSWER_TIMEOUT_MS = 5_000
const PING = JSON.stringify({ _tag: 'Ping' })

/** The half of the pairing that only this page holds; the cookie is the other. */
const browserKey = (): string => {
  try {
    return window.localStorage.getItem(BROWSER_KEY_STORAGE) || 'missing'
  } catch {
    return 'missing'
  }
}
const openSocket = (url: string): WebSocket => new WebSocket(url, [SERVER_RPC_PROTOCOL, browserKey()])

/** A request to this server as the paired browser. */
export const browserFetch = (path: string, init: RequestInit = {}): Promise<Response> =>
  fetch(path, { ...init, cache: 'no-store', headers: { [BROWSER_KEY_HEADER]: browserKey() } })

/** A browser that was removed is sent back to the pairing page. */
async function leaveIfRemoved(): Promise<void> {
  try {
    const response = await browserFetch(PUSH_PATH)
    if (response.status === 401) window.location.replace(PAIR_PATH)
  } catch {
    // Offline: the connection is tried again.
  }
}

/** The server may have been updated while the page was open, and the two must share the same contracts. */
async function reloadIfRebuilt(): Promise<void> {
  try {
    const own = document.querySelector('script[type="module"][src]')?.getAttribute('src')
    const response = await browserFetch('/index.html')
    if (own && response.ok && !(await response.text()).includes(own)) window.location.reload()
  } catch {
    // Offline: checked again at the next connection.
  }
}

const isAnswering = (socket: WebSocket): Promise<boolean> =>
  new Promise(resolve => {
    const timer = setTimeout(() => resolve(false), ANSWER_TIMEOUT_MS)
    socket.addEventListener(
      'message',
      () => {
        clearTimeout(timer)
        resolve(true)
      },
      { once: true },
    )
    socket.send(PING)
  })

/** The server's stand-in for the desktop shell, over its own socket (ADR 0069). */
function createBrowserShell() {
  let generation = 0
  let socket: WebSocket | undefined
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
  const bridge: DesktopRpcBridge = {
    connect: () => {
      close()
      const machine = storedWindowMachine()
      const query = machine === null ? '' : `?${new URLSearchParams({ [BROWSER_MACHINE_PARAMETER]: machine })}`
      const next = openSocket(socketUrl(`${SERVER_BROWSER_PATH}${query}`))
      return new Promise(resolve => {
        const timer = setTimeout(() => {
          next.close()
          fail()
        }, OPEN_TIMEOUT_MS)
        const fail = (): void => {
          clearTimeout(timer)
          const failed: RpcConnectionResult = { _tag: 'Failed', code: 'unavailable' }
          resolve(failed)
          if (socket === next) close()
        }
        next.addEventListener('open', () => {
          clearTimeout(timer)
          socket = next
          generation += 1
          if (generation > 1) void reloadIfRebuilt()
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
  return { bridge, socket: () => socket, close }
}

const BROWSER_PLATFORM = 'web'

/** False in the desktop app. */
export const isBrowser = (): boolean => typeof window !== 'undefined' && window.api?.platform === BROWSER_PLATFORM

/** False when another computer has the files: opening, revealing or saving one would happen there, out of sight. */
export const isMachineAtHand = (): boolean => !isBrowser() && storedWindowMachine() === null

/** In the desktop app the preload already provided the API. */
export function installBrowserApi(): void {
  if (window.api) return
  const shell = createBrowserShell()
  let serverSocket: WebSocket | undefined
  let isChecking = false
  // A phone that slept may hold sockets whose other end is gone, which the browser notices only after minutes.
  const checkConnection = async (): Promise<void> => {
    const checked = shell.socket()
    if (isChecking || document.visibilityState !== 'visible' || !checked) return
    isChecking = true
    const sockets = [checked, serverSocket].filter(socket => socket?.readyState === WebSocket.OPEN)
    const answers = await Promise.all(sockets.map(socket => socket && isAnswering(socket)))
    isChecking = false
    if (answers.includes(false) && shell.socket() === checked) shell.close()
  }
  document.addEventListener('visibilitychange', () => void checkConnection())
  window.addEventListener('online', () => void checkConnection())
  window.api = {
    rpcV1: createServerRoutedBridge(shell.bridge, url => (serverSocket = openSocket(url))),
    versions: { electron: '', chrome: '', node: '' },
    platform: BROWSER_PLATFORM,
  }
}
