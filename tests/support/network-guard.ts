import * as net from 'node:net'

import { afterEach, beforeEach } from 'vitest'

/**
 * Refuses outbound network connections from tests. Every TCP/TLS connection —
 * `node:net`, `node:http(s)`, `node:tls` and the global `fetch` all connect
 * through `net.Socket.prototype.connect` — to a host that is not loopback is
 * recorded and fails like a refused connection. The hook in `refuseNetwork`
 * fails the test from `afterEach` when anything was recorded, so the test
 * fails even when the code under test swallows the connection error. Loopback
 * hosts and IPC paths (Unix sockets, Windows named pipes) stay allowed.
 */

type Connect = typeof net.Socket.prototype.connect

let original: Connect | undefined
let attempts: string[] = []

function isLoopback(host: string): boolean {
  const bare = host.replace(/^\[|\]$/g, '').toLowerCase()
  if (bare === '' || bare === 'localhost' || bare.endsWith('.localhost')) return true
  if (bare === '::1' || bare === '::' || bare === '0.0.0.0') return true
  const v4 = bare.startsWith('::ffff:') ? bare.slice('::ffff:'.length) : bare
  return net.isIPv4(v4) && v4.startsWith('127.')
}

/** The host and port a `connect` call targets, or undefined for an IPC path. */
function target(args: unknown[]): { host: string; port: string } | undefined {
  // net.connect and http agents pass one pre-normalized [options, callback] array.
  const first = Array.isArray(args[0]) ? args[0][0] : args[0]
  if (typeof first === 'object' && first !== null) {
    const options = first as { path?: unknown; host?: unknown; port?: unknown }
    if (typeof options.path === 'string') return undefined
    return { host: typeof options.host === 'string' ? options.host : 'localhost', port: String(options.port) }
  }
  if (typeof first === 'string' && !/^\d+$/.test(first)) return undefined
  return { host: typeof args[1] === 'string' ? args[1] : 'localhost', port: String(first) }
}

/** Patches `net.Socket.prototype.connect`; idempotent. */
export function startNetworkGuard(): void {
  if (original) return
  attempts = []
  const connect = net.Socket.prototype.connect
  original = connect
  net.Socket.prototype.connect = function (this: net.Socket, ...args: unknown[]) {
    const destination = target(args)
    if (!destination || isLoopback(destination.host)) {
      return (connect as (...values: unknown[]) => net.Socket).apply(this, args)
    }
    const address = `${destination.host}:${destination.port}`
    attempts.push(address)
    const error = Object.assign(new Error(`Tests refuse outbound network connections (${address})`), {
      code: 'ECONNREFUSED',
    })
    // Asynchronously, like a real refusal, once the caller has attached its listeners.
    process.nextTick(() => this.destroy(error))
    return this
  } as Connect
}

/** Restores `net.Socket.prototype.connect` and returns the refused destinations. */
export function stopNetworkGuard(): ReadonlyArray<string> {
  if (original) net.Socket.prototype.connect = original
  original = undefined
  const refused = attempts
  attempts = []
  return refused
}

/** Guards every test of the calling file and fails a test that tried to leave loopback. */
export function refuseNetwork(): void {
  beforeEach(startNetworkGuard)
  afterEach(() => {
    const refused = stopNetworkGuard()
    if (refused.length > 0) {
      throw new Error(
        `The test tried to reach the network: ${refused.join(', ')}. Fake the transport (fetch, HttpClient or a port) instead.`,
      )
    }
  })
}
