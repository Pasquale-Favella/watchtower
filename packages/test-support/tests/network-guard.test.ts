import { once } from 'node:events'
import * as https from 'node:https'
import * as net from 'node:net'

import { afterEach, describe, expect, it } from 'vitest'

import { startNetworkGuard, stopNetworkGuard } from '../src/network-guard.js'

afterEach(() => {
  stopNetworkGuard()
})

const refusal = (socket: net.Socket) =>
  once(socket, 'error').then(
    ([error]) => error as NodeJS.ErrnoException,
    () => undefined,
  )

describe('network guard', () => {
  it('refuses a socket to a remote host like a refused connection and records it', async () => {
    startNetworkGuard()
    const error = await refusal(net.connect({ host: '203.0.113.10', port: 9 }))
    expect(error).toMatchObject({ code: 'ECONNREFUSED' })
    expect(error?.message).toContain('203.0.113.10:9')
    expect(stopNetworkGuard()).toEqual(['203.0.113.10:9'])
  })

  it('records fetch and https attempts even when the caller swallows the failure', async () => {
    startNetworkGuard()
    await fetch('http://example.com/').catch(() => undefined)
    const request = https.request('https://example.com/')
    const closed = new Promise(resolve => request.on('close', resolve))
    request.on('error', () => undefined)
    request.end()
    await closed
    expect(stopNetworkGuard()).toEqual(['example.com:80', 'example.com:443'])
  })

  it('lets loopback connections through', async () => {
    const server = net.createServer(socket => socket.end('pong'))
    server.listen(0, '127.0.0.1')
    await once(server, 'listening')
    const { port } = server.address() as net.AddressInfo
    startNetworkGuard()
    try {
      for (const host of ['127.0.0.1', 'localhost']) {
        const socket = net.connect({ host, port })
        socket.setEncoding('utf8')
        const [data] = await once(socket, 'data')
        expect(data).toBe('pong')
        socket.destroy()
      }
      expect(stopNetworkGuard()).toEqual([])
    } finally {
      server.close()
    }
  })

  it('restores the original connect when stopped', () => {
    // Also when a global setup file already started the guard.
    stopNetworkGuard()
    const original = net.Socket.prototype.connect
    startNetworkGuard()
    expect(net.Socket.prototype.connect).not.toBe(original)
    stopNetworkGuard()
    expect(net.Socket.prototype.connect).toBe(original)
  })
})
