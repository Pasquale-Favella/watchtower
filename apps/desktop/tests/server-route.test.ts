import type { RpcConnectionResult } from '@watchtower/shared/rpc/bridge'
import { describe, expect, it } from 'vitest'

import type { DesktopConnectionResult, DesktopRpcBridge } from '../src/platform/electron/preload/rpc.js'
import { createServerRoutedBridge, type ServerSocket } from '../src/platform/electron/preload/server-route.js'

function fakeDesktop(result: DesktopConnectionResult) {
  const sent: string[] = []
  const receivers = new Set<(frame: unknown) => void>()
  const closers = new Set<() => void>()
  const disconnected: number[] = []
  const bridge: DesktopRpcBridge = {
    connect: async () => result,
    send: async frame => {
      sent.push(frame)
    },
    onMessage: receive => {
      receivers.add(receive)
      return () => receivers.delete(receive)
    },
    onClose: close => {
      closers.add(close)
      return () => closers.delete(close)
    },
    disconnect: generation => {
      disconnected.push(generation)
    },
  }
  return {
    bridge,
    sent,
    disconnected,
    deliver: (frame: string) => receivers.forEach(receive => receive(frame)),
    close: () => [...closers].forEach(close => close()),
  }
}

/** Opens on the next turn unless told to fail. */
function fakeSocket(options: { readonly fail?: boolean } = {}) {
  const listeners = new Map<string, Array<(event?: { readonly data: unknown }) => void>>()
  const sent: string[] = []
  const opened: Array<{ readonly url: string; readonly protocols: readonly string[] }> = []
  let readyState = 0
  const emit = (type: string, event?: { readonly data: unknown }) =>
    (listeners.get(type) ?? []).forEach(listener => listener(event))
  const socket: ServerSocket = {
    get readyState() {
      return readyState
    },
    send: data => {
      sent.push(data)
    },
    close: () => {
      if (readyState === 3) return
      readyState = 3
      emit('close')
    },
    addEventListener: ((type: string, listener: (event?: { readonly data: unknown }) => void) => {
      listeners.set(type, [...(listeners.get(type) ?? []), listener])
    }) as ServerSocket['addEventListener'],
  }
  const open = (url: string, protocols: readonly string[]): ServerSocket => {
    opened.push({ url, protocols })
    queueMicrotask(() => {
      if (options.fail) {
        readyState = 3
        emit('error')
        return
      }
      readyState = 1
      emit('open')
    })
    return socket
  }
  return { open, sent, opened, receive: (data: string) => emit('message', { data }), close: () => socket.close() }
}

const routed: DesktopConnectionResult = {
  _tag: 'Connected',
  generation: 7,
  role: 'app',
  server: { url: 'ws://127.0.0.1:4000/rpc', token: 'secret-token' },
}

const request = (id: string, tag: string) => JSON.stringify({ _tag: 'Request', id, tag, payload: {}, headers: [] })

describe('the preload bridge routed between the shell and the server (ADR 0060)', () => {
  it('connects both transports and keeps the token out of the result', async () => {
    const desktop = fakeDesktop(routed)
    const server = fakeSocket()
    const bridge = createServerRoutedBridge(desktop.bridge, server.open)
    const result: RpcConnectionResult = await bridge.connect()
    expect(result).toEqual({ _tag: 'Connected', generation: 7 })
    expect(server.opened).toEqual([
      { url: 'ws://127.0.0.1:4000/rpc', protocols: ['watchtower.rpc.v1', 'secret-token'] },
    ])
  })

  it('sends each request to the process that serves its tag and interrupts it there', async () => {
    const desktop = fakeDesktop(routed)
    const server = fakeSocket()
    const bridge = createServerRoutedBridge(desktop.bridge, server.open)
    await bridge.connect()
    await bridge.send(request('1', 'shell:notice'), 7)
    await bridge.send(request('2', 'store:status'), 7)
    await bridge.send(JSON.stringify({ _tag: 'Interrupt', requestId: '1' }), 7)
    await bridge.send(JSON.stringify({ _tag: 'Interrupt', requestId: '2' }), 7)
    expect(desktop.sent.map(frame => JSON.parse(frame))).toMatchObject([
      { _tag: 'Request', id: '1' },
      { _tag: 'Interrupt', requestId: '1' },
    ])
    expect(server.sent.map(frame => JSON.parse(frame))).toMatchObject([
      { _tag: 'Request', id: '2' },
      { _tag: 'Interrupt', requestId: '2' },
    ])
  })

  it('answers a Ping once, from the shell, and sends acknowledgements to both', async () => {
    const desktop = fakeDesktop(routed)
    const server = fakeSocket()
    const bridge = createServerRoutedBridge(desktop.bridge, server.open)
    await bridge.connect()
    await bridge.send(JSON.stringify({ _tag: 'Ping' }), 7)
    await bridge.send(JSON.stringify({ _tag: 'Ack', requestId: '3' }), 7)
    expect(desktop.sent).toHaveLength(2)
    expect(server.sent).toEqual([JSON.stringify({ _tag: 'Ack', requestId: '3' })])
  })

  it('delivers replies from both processes to the window', async () => {
    const desktop = fakeDesktop(routed)
    const server = fakeSocket()
    const bridge = createServerRoutedBridge(desktop.bridge, server.open)
    await bridge.connect()
    const received: unknown[] = []
    bridge.onMessage(frame => received.push(frame), 7)
    desktop.deliver('from-shell')
    server.receive('{"_tag":"Pong"}')
    expect(received).toEqual(['from-shell', '{"_tag":"Pong"}'])
  })

  it('drops an answer from a machine to what the window asked the shell', async () => {
    const answer = '{"_tag":"Exit","requestId":"1","exit":{}}'
    const disguised = '{"_tag":"Chunk","requestId":"9","values":[],"requestId":"1"}'
    const desktop = fakeDesktop({ ...routed, server: { url: 'ws://127.0.0.1:4000/machines/nas/rpc', token: 't' } })
    const server = fakeSocket()
    const bridge = createServerRoutedBridge(desktop.bridge, server.open)
    await bridge.connect()
    const received: unknown[] = []
    bridge.onMessage(frame => received.push(frame), 7)
    await bridge.send(request('1', 'shell:notice'), 7)
    server.receive(answer)
    server.receive(disguised)
    // Requests the machine leaves open do not push out what the shell is asked.
    for (let id = 10; id < 4_200; id += 1) await bridge.send(request(String(id), 'store:status'), 7)
    server.receive(answer)
    expect(received).toEqual([])
    desktop.deliver(answer)
    expect(received).toEqual([answer])

    server.receive(`[${answer}]`)
    expect(received).toEqual([answer])
    expect(desktop.disconnected).toEqual([7])
  })

  it('closes the whole connection when either side closes', async () => {
    for (const side of ['desktop', 'server'] as const) {
      const desktop = fakeDesktop(routed)
      const server = fakeSocket()
      const bridge = createServerRoutedBridge(desktop.bridge, server.open)
      await bridge.connect()
      let closed = 0
      bridge.onClose(() => closed++, 7)
      if (side === 'desktop') desktop.close()
      else server.close()
      expect(closed).toBe(1)
      expect(desktop.disconnected).toEqual([7])
      await expect(bridge.send(request('1', 'store:status'), 7)).rejects.toThrow()
    }
  })

  it('reports the server unavailable while it is not listening, so the window retries', async () => {
    const desktop = fakeDesktop({ _tag: 'Connected', generation: 2, role: 'app' })
    const bridge = createServerRoutedBridge(desktop.bridge, fakeSocket().open)
    expect(await bridge.connect()).toEqual({ _tag: 'Failed', code: 'unavailable' })
    expect(desktop.disconnected).toEqual([2])
  })

  it('reports the server unavailable when its socket does not open', async () => {
    const desktop = fakeDesktop(routed)
    const bridge = createServerRoutedBridge(desktop.bridge, fakeSocket({ fail: true }).open)
    expect(await bridge.connect()).toEqual({ _tag: 'Failed', code: 'unavailable' })
    expect(desktop.disconnected).toEqual([7])
  })

  it('sends everything to a shell that names no role', async () => {
    const desktop = fakeDesktop({ _tag: 'Connected', generation: 1 })
    const server = fakeSocket()
    const bridge = createServerRoutedBridge(desktop.bridge, server.open)
    expect(await bridge.connect()).toEqual({ _tag: 'Connected', generation: 1 })
    await bridge.send(request('1', 'store:status'), 1)
    expect(desktop.sent).toHaveLength(1)
    expect(server.opened).toEqual([])
  })
})
