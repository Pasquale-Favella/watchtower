import { PAIR_PATH } from '@watchtower/shared/rpc/web'
import * as Effect from 'effect/Effect'
import * as FileSystem from 'effect/FileSystem'
import type * as HttpServerRequest from 'effect/http/HttpServerRequest'
import * as HttpServerResponse from 'effect/http/HttpServerResponse'
import * as Option from 'effect/Option'
import * as Path from 'effect/Path'
import * as Schema from 'effect/Schema'

import { PAIR_PAGE, PAIR_SCRIPT } from './pair-page.js'
import { PairedBrowsers } from './paired-browsers.js'

const COOKIE = 'watchtower-browser'
const COOKIE_LIFETIME = '400 days'
const MAX_PAIR_BODY = 1_024

const CONTENT_TYPES: Readonly<Record<string, string>> = {
  '.css': 'text/css; charset=utf-8',
  '.html': 'text/html; charset=utf-8',
  '.icc': 'application/vnd.iccprofile',
  '.js': 'text/javascript; charset=utf-8',
  '.json': 'application/json',
  '.mjs': 'text/javascript; charset=utf-8',
  '.png': 'image/png',
  '.svg': 'image/svg+xml',
  '.ttf': 'font/ttf',
  '.wasm': 'application/wasm',
  '.webmanifest': 'application/manifest+json',
  '.woff': 'font/woff',
  '.woff2': 'font/woff2',
}

/** What an unpaired browser may load: the pairing page's own files. */
const PUBLIC_FILES: ReadonlySet<string> = new Set(['/manifest.webmanifest', '/icon-192.png', '/icon-512.png'])

const SECURITY_HEADERS = {
  'x-content-type-options': 'nosniff',
  'x-frame-options': 'DENY',
  'referrer-policy': 'no-referrer',
}
const PAIR_POLICY = "default-src 'self'; style-src 'unsafe-inline'; frame-ancestors 'none'"

const decodePairBody = Schema.decodeUnknownEffect(
  Schema.fromJsonString(
    Schema.Struct({
      code: Schema.String.check(Schema.isMaxLength(32)),
      name: Schema.String.check(Schema.isMaxLength(200)),
    }),
  ),
)

const respond = (response: HttpServerResponse.HttpServerResponse, cacheControl = 'no-store') =>
  HttpServerResponse.setHeaders(response, { ...SECURITY_HEADERS, 'cache-control': cacheControl })

const page = (body: string, contentType: string) =>
  HttpServerResponse.setHeaders(respond(HttpServerResponse.text(body, { contentType })), {
    'content-security-policy': PAIR_POLICY,
  })

/**
 * Another site can make a browser send requests here, and only the browser says where they come from. A page of this
 * server has the address the request was sent to.
 */
export const isSameOrigin = (request: HttpServerRequest.HttpServerRequest): boolean => {
  const { origin, host } = request.headers
  return origin !== undefined && host !== undefined && URL.canParse(origin) && new URL(origin).host === host
}

export const pairedBrowser = Effect.fn('WebApp.pairedBrowser')(function* (
  request: HttpServerRequest.HttpServerRequest,
) {
  const token = request.cookies[COOKIE]
  return token ? yield* (yield* PairedBrowsers).authenticate(token) : Option.none()
})

const isLoopback = (host: string | undefined): boolean => /^(127\.0\.0\.1|localhost|\[::1\])(:\d+)?$/.test(host ?? '')

const pair = Effect.fn('WebApp.pair')(function* (request: HttpServerRequest.HttpServerRequest) {
  if (!isSameOrigin(request)) return respond(HttpServerResponse.empty({ status: 403 }))
  if (!(Number(request.headers['content-length']) <= MAX_PAIR_BODY))
    return respond(HttpServerResponse.empty({ status: 413 }))
  const body = yield* Effect.option(Effect.flatMap(request.text, decodePairBody))
  if (Option.isNone(body)) return respond(HttpServerResponse.empty({ status: 400 }))
  const token = yield* (yield* PairedBrowsers).redeem(body.value.code, body.value.name)
  if (Option.isNone(token)) return respond(HttpServerResponse.empty({ status: 403 }))
  return yield* HttpServerResponse.setCookie(respond(HttpServerResponse.empty()), COOKIE, token.value, {
    httpOnly: true,
    // Browsers refuse a secure cookie over plain HTTP, which only this computer can use.
    secure: !isLoopback(request.headers['host']),
    sameSite: 'strict',
    path: '/',
    maxAge: COOKIE_LIFETIME,
  })
})

/** The renderer's build, for paired browsers. `root` is absent when there is no build next to the server. */
export const serveWebApp = Effect.fn('WebApp.serve')(function* (
  root: string | undefined,
  request: HttpServerRequest.HttpServerRequest,
  pathname: string,
) {
  if (root === undefined) return HttpServerResponse.empty({ status: 404 })
  if (request.method === 'POST' && pathname === PAIR_PATH) return yield* pair(request)
  if (request.method !== 'GET' && request.method !== 'HEAD') return HttpServerResponse.empty({ status: 405 })
  if (pathname === '/pair.js') return page(PAIR_SCRIPT, 'text/javascript; charset=utf-8')
  const isPage = pathname === '/' || pathname === PAIR_PATH
  if (!PUBLIC_FILES.has(pathname) && Option.isNone(yield* pairedBrowser(request)))
    return isPage ? page(PAIR_PAGE, 'text/html; charset=utf-8') : respond(HttpServerResponse.empty({ status: 401 }))

  const fs = yield* FileSystem.FileSystem
  const path = yield* Path.Path
  const relative = yield* Effect.option(Effect.try(() => decodeURIComponent(isPage ? '/index.html' : pathname)))
  if (Option.isNone(relative)) return respond(HttpServerResponse.empty({ status: 400 }))
  const file = path.join(root, relative.value)
  if (!file.startsWith(root + path.sep)) return respond(HttpServerResponse.empty({ status: 404 }))
  const bytes = yield* Effect.option(fs.readFile(file))
  if (Option.isNone(bytes)) return respond(HttpServerResponse.empty({ status: 404 }))
  return respond(
    HttpServerResponse.uint8Array(bytes.value, {
      contentType: CONTENT_TYPES[path.extname(file)] ?? 'application/octet-stream',
    }),
    // Vite names these after their content, except the few that PDF.js finds by name.
    pathname.startsWith('/assets/') && !pathname.startsWith('/assets/pdfjs/')
      ? 'private, max-age=31536000, immutable'
      : 'no-cache',
  )
})
