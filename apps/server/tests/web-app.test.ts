import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { request } from 'node:http'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import { NodeServices } from '@effect/platform-node'
import { SERVER_RPC_PROTOCOL } from '@watchtower/shared/rpc/host'
import { BROWSER_KEY_HEADER } from '@watchtower/shared/rpc/web'
import { describe, expect, it } from '@watchtower/test-support/effect'
import * as Effect from 'effect/Effect'
import * as HttpClient from 'effect/http/HttpClient'
import * as HttpClientResponse from 'effect/http/HttpClientResponse'
import * as Layer from 'effect/Layer'
import * as Option from 'effect/Option'
import WebSocket from 'ws'

import { PushNotifications, PushNotificationsLive } from '../src/notifications/push-notifications.js'
import { makePushKeys } from '../src/notifications/web-push.js'
import { serveEndpoint } from '../src/transport/endpoint.js'
import { PairedBrowsers, PairedBrowsersLive } from '../src/web/paired-browsers.js'

const tokens = { app: 'app-token', panel: 'panel-token', beacon: 'beacon-token', host: 'host-token' }

/** 101 when the server accepts the connection. */
const socketStatus = (url: string, headers: Record<string, string>, key?: string) =>
  Effect.callback<number>(resume => {
    const socket = new WebSocket(url, key ? [SERVER_RPC_PROTOCOL, key] : [SERVER_RPC_PROTOCOL], { headers })
    socket.on('open', () => {
      socket.close()
      resume(Effect.succeed(101))
    })
    socket.on('unexpected-response', (_request, response) => resume(Effect.succeed(response.statusCode ?? 0)))
    socket.on('error', () => undefined)
  })

const noNetwork = HttpClient.make(() => Effect.die('No request was expected.'))

const withServer = <A, E>(
  use: (server: {
    origin: string
    port: number
    directory: string
  }) => Effect.Effect<A, E, PairedBrowsers | PushNotifications>,
  options: { readonly http?: HttpClient.HttpClient } = {},
) => {
  const directory = mkdtempSync(join(tmpdir(), 'watchtower-web-'))
  const root = join(directory, 'web')
  mkdirSync(join(root, 'assets'), { recursive: true })
  writeFileSync(join(root, 'index.html'), 'the app')
  writeFileSync(join(root, 'manifest.webmanifest'), '{}')
  writeFileSync(join(root, 'assets', 'index-abc.js'), 'code')
  writeFileSync(join(directory, 'secret.txt'), 'secret')
  return Effect.gen(function* () {
    const port = yield* serveEndpoint({
      tokens,
      port: 0,
      serve: () => Effect.never,
      attachHost: () => Effect.void,
      serveMachine: () => Effect.void,
      serveBrowser: () => Effect.never,
      webRoot: root,
    })
    return yield* use({ origin: `http://127.0.0.1:${port}`, port, directory })
  }).pipe(
    Effect.scoped,
    Effect.provide(
      PushNotificationsLive(join(directory, 'notifications.json')).pipe(
        Layer.provideMerge(PairedBrowsersLive(join(directory, 'browsers.json'))),
        Layer.provideMerge(Layer.succeed(HttpClient.HttpClient, options.http ?? noNetwork)),
        Layer.provideMerge(NodeServices.layer),
      ),
    ),
    Effect.ensuring(Effect.sync(() => rmSync(directory, { recursive: true, force: true }))),
  )
}

const get = (url: string, headers: Record<string, string> = {}) =>
  Effect.promise(async () => {
    const response = await fetch(url, { headers })
    return { status: response.status, body: await response.text(), headers: response.headers }
  })

const redeem = (origin: string, code: string, from = origin) =>
  Effect.promise(async () => {
    const response = await fetch(`${origin}/pair`, {
      method: 'POST',
      headers: { origin: from },
      body: JSON.stringify({ code, name: 'iPhone' }),
    })
    const { key = '' } = response.ok ? ((await response.json()) as { key?: string }) : {}
    return { status: response.status, cookie: response.headers.get('set-cookie') ?? '', key }
  })

const pairAgain = Effect.fnUntraced(function* (browsers: PairedBrowsers['Service']) {
  const secrets = yield* browsers.redeem((yield* browsers.pair).code, 'iPhone')
  return yield* browsers.authenticate(Option.getOrThrow(secrets))
})

describe('Watchtower in a browser (ADR 0069)', () => {
  it.live('shows an unpaired browser the pairing page and nothing else', () =>
    withServer(({ origin, port }) =>
      Effect.gen(function* () {
        const page = yield* get(origin)
        expect(page.body).toContain('Connect to Watchtower')
        expect(page.body).not.toContain('the app')
        expect((yield* get(`${origin}/manifest.webmanifest`)).status).toBe(200)
        expect((yield* get(`${origin}/index.html`)).status).toBe(401)
        expect((yield* get(`${origin}/assets/index-abc.js`)).status).toBe(401)
        expect(yield* socketStatus(`ws://127.0.0.1:${port}/rpc`, { origin })).toBe(401)
      }),
    ),
  )

  it.live('pairs a browser once per code and then serves the app and its connections', () =>
    withServer(({ origin, port, directory }) =>
      Effect.gen(function* () {
        const browsers = yield* PairedBrowsers
        const { code } = yield* browsers.pair
        expect((yield* redeem(origin, 'WRONG234')).status).toBe(403)
        const { status, cookie, key } = yield* redeem(origin, `${code.slice(0, 4)}-${code.slice(4).toLowerCase()}`)
        expect(status).toBe(200)
        expect(cookie).toMatch(/HttpOnly/)
        expect(cookie).toMatch(/SameSite=Strict/)
        expect((yield* redeem(origin, code)).status).toBe(403)

        const signedIn = { cookie: cookie.split(';')[0] ?? '' }
        const token = signedIn.cookie.split('=')[1] ?? ''
        expect(readFileSync(join(directory, 'browsers.json'), 'utf8')).not.toContain(token)
        expect(readFileSync(join(directory, 'browsers.json'), 'utf8')).not.toContain(key)
        expect((yield* get(origin, signedIn)).body).toBe('the app')
        const asset = yield* get(`${origin}/assets/index-abc.js`, signedIn)
        expect(asset.headers.get('content-type')).toContain('text/javascript')
        expect((yield* get(`${origin}/..%2fsecret.txt`, signedIn)).body).not.toContain('secret')

        const rpc = `ws://127.0.0.1:${port}/rpc`
        expect(yield* socketStatus(rpc, { ...signedIn, origin }, key)).toBe(101)
        expect(yield* socketStatus(`ws://127.0.0.1:${port}/browser`, { ...signedIn, origin }, key)).toBe(101)
        expect(yield* socketStatus(`ws://127.0.0.1:${port}/capabilities`, { ...signedIn, origin }, key)).toBe(401)
        // Another site cannot use the browser's cookie.
        expect(yield* socketStatus(rpc, { ...signedIn, origin: 'https://example.com' }, key)).toBe(401)
        expect(yield* socketStatus(rpc, signedIn, key)).toBe(401)
        // Nor can another program on this host, which gets the cookie but not the key.
        expect(yield* socketStatus(rpc, { ...signedIn, origin })).toBe(401)
        expect(yield* socketStatus(rpc, { ...signedIn, origin }, 'guess')).toBe(401)
        expect((yield* get(`${origin}/push`, signedIn)).status).toBe(401)
      }),
    ),
  )

  it.live('trusts plain HTTP only from this computer', () =>
    withServer(({ origin }) =>
      Effect.gen(function* () {
        const { code } = yield* (yield* PairedBrowsers).pair
        const from = (scheme: string) =>
          Effect.promise(
            () =>
              new Promise<{ status: number; cookie: string }>((done, fail) => {
                const body = JSON.stringify({ code, name: 'iPhone' })
                const headers = {
                  host: 'nas.example.ts.net',
                  origin: `${scheme}://nas.example.ts.net`,
                  'content-length': body.length,
                }
                request(`${origin}/pair`, { method: 'POST', headers }, response => {
                  response.resume()
                  done({ status: response.statusCode ?? 0, cookie: String(response.headers['set-cookie']) })
                })
                  .on('error', fail)
                  .end(body)
              }),
          )
        expect((yield* from('http')).status).toBe(403)
        const paired = yield* from('https')
        expect(paired.status).toBe(200)
        expect(paired.cookie).toMatch(/^__Host-.*Secure/)
      }),
    ),
  )

  it.live('refuses a pairing sent by another site', () =>
    withServer(({ origin }) =>
      Effect.gen(function* () {
        const { code } = yield* (yield* PairedBrowsers).pair
        expect((yield* redeem(origin, code, 'https://example.com')).status).toBe(403)
      }),
    ),
  )

  it.live('voids a code after repeated wrong guesses', () =>
    withServer(({ origin }) =>
      Effect.gen(function* () {
        const { code } = yield* (yield* PairedBrowsers).pair
        for (let guess = 0; guess < 10; guess += 1) yield* redeem(origin, 'WRONG234')
        expect((yield* redeem(origin, code)).status).toBe(403)
      }),
    ),
  )

  it.live('closes the connections of a browser that is removed', () =>
    withServer(({ origin, port }) =>
      Effect.gen(function* () {
        const browsers = yield* PairedBrowsers
        const { cookie, key } = yield* redeem(origin, (yield* browsers.pair).code)
        const signedIn = { cookie: cookie.split(';')[0] ?? '', origin }
        const socket = new WebSocket(`ws://127.0.0.1:${port}/rpc`, [SERVER_RPC_PROTOCOL, key], { headers: signedIn })
        yield* Effect.promise(() => new Promise(done => socket.on('open', done)))
        const closed = new Promise(done => socket.on('close', done))
        const [browser] = yield* browsers.list
        yield* browsers.remove(browser?.id ?? '')
        yield* Effect.promise(() => closed)
        expect(yield* socketStatus(`ws://127.0.0.1:${port}/rpc`, signedIn, key)).toBe(401)
      }),
    ),
  )

  it.live('sends notifications to a browser that asked, until it withdraws', () => {
    const sent: Array<{ url: string; headers: Record<string, string | undefined> }> = []
    let answer = 201
    let replaceMeanwhile: Effect.Effect<number> = Effect.succeed(204)
    const http = HttpClient.make(request => {
      sent.push({ url: request.url, headers: request.headers })
      return Effect.as(replaceMeanwhile, HttpClientResponse.fromWeb(request, new Response(null, { status: answer })))
    })
    return withServer(
      ({ origin }) =>
        Effect.gen(function* () {
          const { cookie, key } = yield* redeem(origin, (yield* (yield* PairedBrowsers).pair).code)
          const signedIn = { cookie: cookie.split(';')[0] ?? '', [BROWSER_KEY_HEADER]: key }
          const change = (method: string, body?: object, from = origin) =>
            Effect.promise(async () => {
              const init = { method, headers: { ...signedIn, origin: from } }
              return (await fetch(`${origin}/push`, body ? { ...init, body: JSON.stringify(body) } : init)).status
            })
          const isSubscribed = Effect.map(get(`${origin}/push`, signedIn), ({ body }) => JSON.parse(body).subscribed)
          const keys = makePushKeys()
          const subscription = {
            endpoint: 'https://push.example/device',
            p256dh: keys.publicKey,
            auth: 'BTBZMqHH6r4Tts7J_aSIgg',
          }
          const push = yield* PushNotifications
          const message = { title: 'Fix the login', body: 'Waiting for you', tag: ':1', url: '/' }

          expect((yield* get(`${origin}/push`)).status).toBe(401)
          expect(yield* change('PUT', subscription, 'https://example.com')).toBe(403)
          expect(yield* change('PUT', { ...subscription, endpoint: 'http://push.example/device' })).toBe(400)
          yield* push.send(message)
          expect(sent).toHaveLength(0)

          expect(yield* change('PUT', subscription)).toBe(204)
          expect(yield* isSubscribed).toBe(true)
          yield* push.send(message)
          expect(sent[0]).toMatchObject({
            url: subscription.endpoint,
            headers: { 'content-encoding': 'aes128gcm', authorization: expect.stringMatching(/^vapid t=/) },
          })

          // The same device, paired once more, is still told once.
          const { id: secondPairing } = Option.getOrThrow(yield* pairAgain(yield* PairedBrowsers))
          yield* push.subscribe(secondPairing, subscription)
          yield* push.send(message)
          expect(sent).toHaveLength(2)
          expect(yield* change('PUT', subscription)).toBe(204)

          // The device subscribed again while the answer about its old address was on the way.
          answer = 410
          replaceMeanwhile = change('PUT', { ...subscription, endpoint: 'https://push.example/new' })
          yield* push.send(message)
          expect(yield* isSubscribed).toBe(true)
          replaceMeanwhile = Effect.succeed(204)
          yield* push.send(message)
          expect(yield* isSubscribed).toBe(false)
        }),
      { http },
    )
  })
})
