import { expect, test } from '@playwright/test'

import type { Api } from '../src/platform/electron/preload/index.js'
import { dismissOnboarding, withApp } from './app'
import { invokeRpc } from './rpc-probe'
import { switchVertical } from './verticals'

test('sandboxed preload carries RPC frames and replaces the connection after reload', async () => {
  await withApp(async ({ app, window }) => {
    await window.waitForFunction(() =>
      Boolean((globalThis as typeof globalThis & { window: { api: Api } }).window.api?.rpcV1),
    )
    const security = await app.evaluate(({ BrowserWindow }) => {
      const main = BrowserWindow.getAllWindows().find(win => win.webContents.getURL().endsWith('/index.html'))
      // Electron exposes this runtime introspection method without a public declaration.
      const contents = main?.webContents as
        (Electron.WebContents & { getLastWebPreferences(): Electron.WebPreferences }) | undefined
      const preferences = contents?.getLastWebPreferences()
      return {
        sandbox: preferences?.sandbox,
        contextIsolation: preferences?.contextIsolation,
        nodeIntegration: preferences?.nodeIntegration,
      }
    })
    expect(security).toEqual({ sandbox: true, contextIsolation: true, nodeIntegration: false })

    const query = () =>
      window.evaluate(async () => {
        const bridge = (globalThis as typeof globalThis & { window: { api: Api } }).window.api.rpcV1
        const connection = await bridge.connect()
        if (connection._tag !== 'Connected') throw new Error(`RPC connection failed: ${connection.code}`)
        const response = await new Promise<unknown>((resolve, reject) => {
          const timer = setTimeout(() => {
            unsubscribe()
            reject(new Error('RPC query timed out'))
          }, 30_000)
          const unsubscribe = bridge.onMessage(raw => {
            if (typeof raw !== 'string') return
            const frame = JSON.parse(raw)
            if (frame._tag !== 'Exit' || frame.requestId !== 'sandbox-probe') return
            clearTimeout(timer)
            unsubscribe()
            resolve(frame.exit)
          }, connection.generation)
          bridge
            .send(
              JSON.stringify({ _tag: 'Request', id: 'sandbox-probe', tag: 'store:status', payload: null, headers: [] }),
              connection.generation,
            )
            .catch(error => {
              clearTimeout(timer)
              unsubscribe()
              reject(error)
            })
        })
        const browser = (globalThis as typeof globalThis & { window: object }).window
        return { connection, response, rawIpc: 'ipcRenderer' in browser, nodeRequire: 'require' in browser }
      })
    const first = await query()
    expect(first).toMatchObject({
      connection: { _tag: 'Connected' },
      response: { _tag: 'Success', value: { scanned: expect.any(Boolean) } },
      rawIpc: false,
      nodeRequire: false,
    })
    await window.reload()
    await window.waitForFunction(() =>
      Boolean((globalThis as typeof globalThis & { window: { api: Api } }).window.api?.rpcV1),
    )
    const second = await query()
    expect(second.response).toMatchObject({ _tag: 'Success' })
    expect(second.connection.generation).toBeGreaterThan(first.connection.generation)
  })
})

test('Overview native RPC refreshes pricing after reconnect without reload', async () => {
  await withApp(async ({ app, window }) => {
    await dismissOnboarding(window)
    await switchVertical(window, 'Analytics')
    await expect(window.getByText('Total spend', { exact: true })).toBeVisible()

    const totalSpend = window
      .getByText('Total spend', { exact: true })
      .locator('xpath=following-sibling::div//span')
      .first()
    expect(
      await invokeRpc(window, 'models:setPrice', {
        model: 'gpt-5.2-codex',
        inputPricePerMillion: 1_000_000,
        outputPricePerMillion: 2_000_000,
      }),
    ).toMatchObject({ ok: true, value: { ok: true, configRevision: expect.any(Number) } })
    await expect(totalSpend).toHaveText('$64.00')

    const pausedListenerCount = await app.evaluate(({ ipcMain }) => {
      const channel = 'rpc:v1:connect'
      const listeners = ipcMain.rawListeners(channel) as Array<Parameters<typeof ipcMain.on>[1]>
      const testGlobal = globalThis as typeof globalThis & {
        __watchtowerE2eRpcConnectListeners?: typeof listeners
      }
      testGlobal.__watchtowerE2eRpcConnectListeners = listeners
      for (const listener of listeners) ipcMain.removeListener(channel, listener)
      return listeners.length
    })
    expect(pausedListenerCount).toBeGreaterThan(0)

    try {
      // A test-owned connection replaces the renderer's (ADR 0060): the shell hands it the window's Watchtower server
      // address and token, and the write crosses the authenticated production server and its worker while renderer
      // reconnection remains paused.
      await app.evaluate(async ({ BrowserWindow }) => {
        const sender = BrowserWindow.getAllWindows().find(win =>
          win.webContents.getURL().endsWith('/index.html'),
        )?.webContents
        const listeners = (
          globalThis as typeof globalThis & {
            __watchtowerE2eRpcConnectListeners?: Array<Parameters<Electron.IpcMain['on']>[1]>
          }
        ).__watchtowerE2eRpcConnectListeners
        if (!sender || !listeners?.length) throw new Error('Authenticated RPC endpoint unavailable')
        const requestId = 2_000_000_000
        let endpoint: Electron.MessagePortMain | undefined
        let server: { readonly url: string; readonly token: string } | undefined
        const postMessage = sender.postMessage
        try {
          sender.postMessage = (channel, message, ports) => {
            if (channel === 'rpc:v1:port' && message?.requestId === requestId) {
              endpoint = ports?.[0]
              server = message?.server
            } else postMessage.call(sender, channel, message, ports)
          }
          listeners[0]({ sender, senderFrame: sender.mainFrame } as Electron.IpcMainEvent, { version: 1, requestId })
        } finally {
          sender.postMessage = postMessage
        }
        endpoint?.close()
        if (!server) throw new Error('RPC control endpoint was not handed a server connection')
        const socket = new WebSocket(server.url, ['watchtower.rpc.v1', server.token])
        await new Promise<void>((resolve, reject) => {
          let settled = false
          const finish = (error?: Error) => {
            if (settled) return
            settled = true
            clearTimeout(timer)
            socket.close()
            if (error) reject(error)
            else resolve()
          }
          const timer = setTimeout(() => finish(new Error('RPC gap write timed out')), 10_000)
          socket.addEventListener('close', () =>
            finish(new Error('RPC control connection closed before acknowledgement')),
          )
          socket.addEventListener('message', event => {
            if (typeof event.data !== 'string') return
            const frame = JSON.parse(event.data)
            if (frame._tag !== 'Exit' || frame.requestId !== 'e2e-gap-price') return
            if (frame.exit?._tag === 'Success' && frame.exit.value?.ok === true) finish()
            else finish(new Error('RPC gap write failed'))
          })
          socket.addEventListener('open', () =>
            socket.send(
              JSON.stringify({
                _tag: 'Request',
                id: 'e2e-gap-price',
                tag: 'models:setPrice',
                headers: [],
                payload: { model: 'gpt-5.2-codex', inputPricePerMillion: 2_000_000, outputPricePerMillion: 2_000_000 },
              }),
            ),
          )
        })
      })
      await expect(totalSpend).toHaveText('$64.00')
    } finally {
      await app.evaluate(({ ipcMain }) => {
        const channel = 'rpc:v1:connect'
        const testGlobal = globalThis as typeof globalThis & {
          __watchtowerE2eRpcConnectListeners?: Array<Parameters<typeof ipcMain.on>[1]>
        }
        const listeners = testGlobal.__watchtowerE2eRpcConnectListeners ?? []
        for (const listener of listeners) ipcMain.on(channel, listener)
        delete testGlobal.__watchtowerE2eRpcConnectListeners
      })
    }

    await expect(totalSpend).toHaveText('$96.00')
  })
})
