import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import { installBrowserApi } from '../src/renderer/platform/lib/browser-api.js'

class FakeSocket extends EventTarget {
  static readonly OPEN = 1
  static opened: FakeSocket[] = []
  static opens = true
  readyState = 0
  answers = true
  constructor(
    readonly url: string,
    readonly protocols: readonly string[],
  ) {
    super()
    FakeSocket.opened.push(this)
    if (FakeSocket.opens)
      queueMicrotask(() => {
        this.readyState = 1
        this.dispatchEvent(new Event('open'))
      })
  }
  send(): void {
    if (this.answers) this.dispatchEvent(new MessageEvent('message', { data: '{"_tag":"Pong"}' }))
  }
  close(): void {
    this.readyState = 3
  }
}

let page: { api?: Window['api'] | undefined }
let documentEvents: EventTarget
let respond: (path: string) => Response
const reload = vi.fn()
const replace = vi.fn()

beforeEach(() => {
  vi.useFakeTimers()
  FakeSocket.opened = []
  FakeSocket.opens = true
  reload.mockClear()
  replace.mockClear()
  respond = () => new Response('<script type="module" src="/assets/index-old.js"></script>')
  documentEvents = Object.assign(new EventTarget(), {
    visibilityState: 'visible',
    querySelector: () => ({ getAttribute: () => '/assets/index-old.js' }),
  })
  const storage = { getItem: (key: string) => (key === 'watchtower.browser.key' ? 'the-key' : null) }
  page = Object.assign(new EventTarget(), {
    api: undefined,
    location: { origin: 'https://nas.example.ts.net', reload, replace },
    localStorage: storage,
    sessionStorage: { getItem: () => null },
  })
  vi.stubGlobal('window', page)
  vi.stubGlobal('document', documentEvents)
  vi.stubGlobal('WebSocket', FakeSocket)
  vi.stubGlobal(
    'fetch',
    vi.fn(async (path: string) => respond(path)),
  )
  installBrowserApi()
})
afterEach(() => {
  vi.unstubAllGlobals()
  vi.useRealTimers()
})

const connect = async () => {
  const result = await page.api?.rpcV1.connect()
  if (result?._tag !== 'Connected') throw new Error('Expected a connection.')
  const closed = vi.fn()
  page.api?.rpcV1.onClose(closed, result.generation)
  return closed
}

describe('the connection of a browser (ADR 0069)', () => {
  it('offers its key to both sockets', async () => {
    await connect()
    expect(FakeSocket.opened.map(({ url, protocols }) => [url, protocols[1]])).toEqual([
      ['wss://nas.example.ts.net/browser', 'the-key'],
      ['wss://nas.example.ts.net/rpc', 'the-key'],
    ])
  })

  it('gives up on a socket that never opens', async () => {
    FakeSocket.opens = false
    const result = page.api?.rpcV1.connect()
    await vi.advanceTimersByTimeAsync(10_000)
    expect(await result).toEqual({ _tag: 'Failed', code: 'unavailable' })
  })

  it('drops a connection that no longer answers when the page is seen again', async () => {
    const closed = await connect()
    documentEvents.dispatchEvent(new Event('visibilitychange'))
    await vi.advanceTimersByTimeAsync(5_000)
    expect(closed).not.toHaveBeenCalled()

    for (const socket of FakeSocket.opened) socket.answers = socket.url.endsWith('/browser')
    documentEvents.dispatchEvent(new Event('visibilitychange'))
    await vi.advanceTimersByTimeAsync(5_000)
    expect(closed).toHaveBeenCalledOnce()
  })

  it('reloads when the server was updated while it was away', async () => {
    const reconnect = async () => {
      for (const socket of FakeSocket.opened) socket.answers = false
      documentEvents.dispatchEvent(new Event('visibilitychange'))
      await vi.advanceTimersByTimeAsync(5_000)
      await connect()
      await vi.advanceTimersByTimeAsync(0)
    }
    await connect()
    await reconnect()
    expect(reload).not.toHaveBeenCalled()
    respond = () => new Response('<script type="module" src="/assets/index-new.js"></script>')
    await reconnect()
    expect(reload).toHaveBeenCalledOnce()
  })

  it('returns to the pairing page once it was removed', async () => {
    FakeSocket.opens = false
    respond = () => new Response(null, { status: 401 })
    void page.api?.rpcV1.connect()
    FakeSocket.opened[0]?.dispatchEvent(new Event('error'))
    await vi.advanceTimersByTimeAsync(0)
    expect(replace).toHaveBeenCalledWith('/pair')
  })
})
