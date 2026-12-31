import type { RpcBridge, RpcConnectionResult } from './bridge.js'
import { SERVER_RPC_PATH, SERVER_RPC_PROTOCOL } from './host.js'
import { rpcRouteFor, type RpcWindowRole } from './routing.js'

/** Stays out of the page's world: it holds the server token. */
export interface DesktopServerEndpoint {
  readonly url: string
  readonly token: string
}
/** With a role, `server` is set once it listens. A shell that names no role serves every request itself. */
export type DesktopConnectionResult =
  | (Extract<RpcConnectionResult, { _tag: 'Connected' }> & {
      readonly role?: RpcWindowRole
      readonly server?: DesktopServerEndpoint
    })
  | Extract<RpcConnectionResult, { _tag: 'Failed' }>
/** `connect` also yields the window's server endpoint. */
export interface DesktopRpcBridge extends Omit<RpcBridge, 'connect'> {
  readonly connect: () => Promise<DesktopConnectionResult>
}

/** The part of WebSocket the sandboxed preload uses. */
export interface ServerSocket {
  readonly readyState: number
  send(data: string): void
  close(code?: number): void
  addEventListener(type: 'open' | 'close' | 'error', listener: () => void): void
  addEventListener(type: 'message', listener: (event: { readonly data: unknown }) => void): void
}

const OPEN = 1
/** Request ids whose Interrupt must reach the process that runs them; the oldest are dropped past this many. */
const MAX_ROUTED_REQUESTS = 4_096
const unavailable: RpcConnectionResult = { _tag: 'Failed', code: 'unavailable' }
/** Reads what a frame answers without decoding a possibly large one. */
const ANSWER_PREFIX = /^\{"_tag":"(Exit|Chunk)","requestId":"?([^",]+)"?,/

function safely(callback: () => void): void {
  try {
    callback()
  } catch {
    /* Peer or consumer is already gone. */
  }
}

interface ClientFrame {
  readonly _tag?: unknown
  readonly id?: unknown
  readonly tag?: unknown
  readonly requestId?: unknown
}

/** Another machine's frames are decoded in full: it could write one that only looks like the server's own. */
function answeredBy(frame: string, isOtherMachine: boolean): { readonly tag: unknown; readonly id: string } {
  if (!isOtherMachine) {
    const [, tag, id = ''] = ANSWER_PREFIX.exec(frame) ?? []
    return { tag, id }
  }
  const message = JSON.parse(frame) as ClientFrame | null
  // The client also reads a list of one, and any other list ends the connection anyway.
  if (typeof message !== 'object' || message === null || Array.isArray(message)) throw new Error('unexpected frame')
  return { tag: message._tag, id: String(message.requestId) }
}

/** Never one for the shell: a server that leaves requests open could otherwise answer it. */
function forgetOldest(routes: Map<string, 'desktop' | 'server'>): void {
  for (const [id, target] of routes)
    if (target === 'server') {
      routes.delete(id)
      return
    }
}

interface ActiveRoute {
  readonly generation: number
  readonly role: RpcWindowRole
  /** Absent when the shell serves every request itself. */
  readonly socket: ServerSocket | undefined
  /** An Interrupt sent to the process that never saw the request would come back as a second Exit. */
  readonly routes: Map<string, 'desktop' | 'server'>
  readonly stops: Array<() => void>
}

/**
 * One logical RPC connection over two transports (ADR 0060). Either side closing closes both, and the window
 * reconnects. The server token never leaves the preload world.
 */
export function createServerRoutedBridge(
  desktop: DesktopRpcBridge,
  openSocket: (url: string, protocols: readonly string[]) => ServerSocket,
  openTimeoutMs = 10_000,
): RpcBridge {
  let active: ActiveRoute | undefined
  let pending: Promise<RpcConnectionResult> | undefined
  const messageListeners = new Set<{ generation: number; receive: (frame: unknown) => void }>()
  const closeListeners = new Set<{ generation: number; close: () => void }>()

  const deliver = (generation: number, frame: unknown): void => {
    for (const listener of [...messageListeners])
      if (listener.generation === generation) safely(() => listener.receive(frame))
  }

  const closeActive = (route: ActiveRoute): void => {
    if (active !== route) return
    active = undefined
    for (const stop of route.stops.splice(0)) safely(stop)
    safely(() => route.socket?.close(1000))
    safely(() => desktop.disconnect(route.generation))
    for (const listener of [...closeListeners]) {
      if (listener.generation !== route.generation) continue
      closeListeners.delete(listener)
      safely(listener.close)
    }
    for (const listener of messageListeners)
      if (listener.generation === route.generation) messageListeners.delete(listener)
  }

  const open = (endpoint: DesktopServerEndpoint): Promise<ServerSocket | undefined> =>
    new Promise(resolve => {
      let socket: ServerSocket
      try {
        socket = openSocket(endpoint.url, [SERVER_RPC_PROTOCOL, endpoint.token])
      } catch {
        resolve(undefined)
        return
      }
      const timer = setTimeout(() => {
        safely(() => socket.close())
        resolve(undefined)
      }, openTimeoutMs)
      socket.addEventListener('open', () => {
        clearTimeout(timer)
        resolve(socket)
      })
      const fail = (): void => {
        clearTimeout(timer)
        resolve(undefined)
      }
      socket.addEventListener('error', fail)
      socket.addEventListener('close', fail)
    })

  const connect = async (): Promise<RpcConnectionResult> => {
    const result = await desktop.connect()
    if (result._tag !== 'Connected') return result
    const { generation, role, server } = result
    if (!role) {
      // A shell that names no role serves every request itself.
      const route: ActiveRoute = { generation, role: 'app', socket: undefined, routes: new Map(), stops: [] }
      active = route
      route.stops.push(desktop.onMessage(frame => deliver(generation, frame), generation))
      route.stops.push(desktop.onClose(() => closeActive(route), generation))
      return { _tag: 'Connected', generation }
    }
    // The server is starting or restarting: the window retries.
    if (!server) {
      desktop.disconnect(generation)
      return unavailable
    }
    const socket = await open(server)
    if (!socket || socket.readyState !== OPEN) {
      desktop.disconnect(generation)
      return unavailable
    }
    const route: ActiveRoute = { generation, role, socket, routes: new Map(), stops: [] }
    active = route
    route.stops.push(
      desktop.onMessage(frame => {
        if (typeof frame === 'string') {
          const answer = answeredBy(frame, false)
          if (answer.tag === 'Exit') route.routes.delete(answer.id)
        }
        deliver(generation, frame)
      }, generation),
    )
    route.stops.push(desktop.onClose(() => closeActive(route), generation))
    const isOtherMachine = new URL(server.url).pathname !== SERVER_RPC_PATH
    socket.addEventListener('message', event => {
      if (active !== route || typeof event.data !== 'string') return
      try {
        const answer = answeredBy(event.data, isOtherMachine)
        // Only the shell may answer what the window asked the shell.
        if (route.routes.get(answer.id) === 'desktop') return
        if (answer.tag === 'Exit') route.routes.delete(answer.id)
      } catch {
        closeActive(route)
        return
      }
      deliver(generation, event.data)
    })
    socket.addEventListener('close', () => closeActive(route))
    socket.addEventListener('error', () => closeActive(route))
    return { _tag: 'Connected', generation }
  }

  const sendTo = (route: ActiveRoute, target: 'desktop' | 'server', frame: string): Promise<void> => {
    const socket = route.socket
    if (target === 'desktop' || !socket) return desktop.send(frame, route.generation)
    try {
      if (socket.readyState !== OPEN) throw new Error('closed')
      socket.send(frame)
      return Promise.resolve()
    } catch {
      closeActive(route)
      return Promise.reject(new Error('RPC send failed'))
    }
  }

  return {
    connect: () => {
      if (active) return Promise.resolve({ _tag: 'Connected', generation: active.generation })
      pending ??= connect().finally(() => {
        pending = undefined
      })
      return pending
    },
    send: (frame, generation) => {
      const route = active
      if (!route || route.generation !== generation) return Promise.reject(new Error('RPC connection unavailable'))
      if (!route.socket) return desktop.send(frame, generation)
      let message: ClientFrame
      try {
        message = JSON.parse(frame) as ClientFrame
      } catch {
        return Promise.reject(new Error('RPC send failed'))
      }
      switch (message._tag) {
        case 'Request': {
          const target = rpcRouteFor(route.role, String(message.tag))
          const id = String(message.id)
          route.routes.set(id, target)
          if (route.routes.size > MAX_ROUTED_REQUESTS) forgetOldest(route.routes)
          return sendTo(route, target, frame)
        }
        case 'Interrupt': {
          const id = String(message.requestId)
          const target = route.routes.get(id) ?? 'server'
          route.routes.delete(id)
          return sendTo(route, target, frame)
        }
        // Only the shell answers a Ping. Acknowledgements and the end of input go to both, which ignore unknown request
        // ids.
        case 'Ping':
          return sendTo(route, 'desktop', frame)
        default:
          return Promise.all([sendTo(route, 'desktop', frame), sendTo(route, 'server', frame)]).then(() => undefined)
      }
    },
    onMessage: (receive, generation) => {
      const listener = { generation, receive }
      messageListeners.add(listener)
      return () => {
        messageListeners.delete(listener)
      }
    },
    onClose: (close, generation) => {
      if (active?.generation !== generation) {
        safely(close)
        return () => undefined
      }
      const listener = { generation, close }
      closeListeners.add(listener)
      return () => {
        closeListeners.delete(listener)
      }
    },
    disconnect: generation => {
      if (active?.generation === generation) closeActive(active)
    },
  }
}
