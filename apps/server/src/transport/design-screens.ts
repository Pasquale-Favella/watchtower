import { randomBytes } from 'node:crypto'

import { WorkspaceDesigns } from '@watchtower/core/application/commands/designs'
import { DesignFiles } from '@watchtower/infrastructure/workspace/design-files'
import { designFilesUrl } from '@watchtower/shared/rpc/design'
import { designScreenVersionRefSchema } from '@watchtower/shared/schemas/design'
import { type DesignFileName, designFileNameSchema } from '@watchtower/shared/schemas/design-file'
import * as Context from 'effect/Context'
import * as Deferred from 'effect/Deferred'
import * as Effect from 'effect/Effect'
import * as HttpServerResponse from 'effect/http/HttpServerResponse'
import * as Layer from 'effect/Layer'
import * as Option from 'effect/Option'
import * as Schema from 'effect/Schema'

const decodeRef = Schema.decodeUnknownOption(designScreenVersionRefSchema)
const decodeFileName = Schema.decodeUnknownOption(designFileNameSchema)

/** Agents and imported files write screens: they get no script, no network, and an origin of their own. */
const screenPolicy = (filesUrl: string) => ({
  'content-security-policy': [
    "default-src 'none'",
    "style-src 'unsafe-inline'",
    `img-src data: ${filesUrl}`,
    `font-src data: ${filesUrl}`,
    "form-action 'none'",
    "base-uri 'none'",
    'sandbox',
  ].join('; '),
})
const FILE_TYPES: Readonly<Record<string, string>> = {
  png: 'image/png',
  jpg: 'image/jpeg',
  gif: 'image/gif',
  webp: 'image/webp',
  avif: 'image/avif',
  svg: 'image/svg+xml',
  woff2: 'font/woff2',
  woff: 'font/woff',
  ttf: 'font/ttf',
  otf: 'font/otf',
}
const FILE_HEADERS = {
  // An SVG can hold scripts, which would run if it were opened as a page.
  'content-security-policy': "default-src 'none'; style-src 'unsafe-inline'; sandbox",
  // Fonts load only with it, because a screen has an origin of its own.
  'access-control-allow-origin': '*',
}
const COMMON_HEADERS = {
  'x-content-type-options': 'nosniff',
  'referrer-policy': 'no-referrer',
  'cache-control': 'private, max-age=31536000, immutable',
}

/** Serves screens to iframes. They cannot send a token, so the address itself is the secret. */
export class DesignScreens extends Context.Service<
  DesignScreens,
  {
    /** Waits until the endpoint listens. */
    readonly url: Effect.Effect<string>
    readonly listening: (port: number) => Effect.Effect<void>
    /** Null for a path outside this address. */
    readonly respond: (pathname: string) => Effect.Effect<HttpServerResponse.HttpServerResponse | null>
  }
>()('watchtower/server/DesignScreens') {
  static readonly layer = Layer.effect(
    DesignScreens,
    Effect.gen(function* () {
      const designs = yield* WorkspaceDesigns
      const files = yield* DesignFiles
      const root = `/design/${randomBytes(32).toString('base64url')}`
      const port = yield* Deferred.make<number>()
      const url = Effect.map(Deferred.await(port), value => `http://127.0.0.1:${value}${root}`)
      const respondFile = (name: DesignFileName) =>
        files.read(name).pipe(
          Effect.map(bytes =>
            HttpServerResponse.uint8Array(bytes, { contentType: FILE_TYPES[name.split('.')[1] ?? ''] }).pipe(
              HttpServerResponse.setHeaders({ ...COMMON_HEADERS, ...FILE_HEADERS }),
            ),
          ),
          Effect.catchTag('DesignFileError', ({ code }) =>
            Effect.succeed(HttpServerResponse.empty({ status: code === 'not-found' ? 404 : 503 })),
          ),
        )
      return DesignScreens.of({
        url,
        listening: value => Effect.asVoid(Deferred.succeed(port, value)),
        respond: Effect.fn('DesignScreens.respond')(function* (pathname) {
          if (!pathname.startsWith(`${root}/`)) return null
          const [screenId, version, kind, ...rest] = pathname.slice(root.length + 1).split('/')
          if (screenId === 'files') {
            const name = decodeFileName(version)
            return Option.isSome(name) && kind === undefined ? yield* respondFile(name.value) : null
          }
          const ref = decodeRef({ screenId, version: Number(version) })
          if (Option.isNone(ref) || rest.length > 0 || (kind !== undefined && kind !== 'thumbnail')) return null
          const body =
            kind === undefined
              ? Effect.zipWith(designs.html(ref.value), url, (html, base) =>
                  HttpServerResponse.html(html).pipe(HttpServerResponse.setHeaders(screenPolicy(designFilesUrl(base)))),
                )
              : Effect.map(designs.thumbnail(ref.value), jpeg =>
                  HttpServerResponse.uint8Array(Buffer.from(jpeg, 'base64'), { contentType: 'image/jpeg' }),
                )
          return yield* body.pipe(
            Effect.map(HttpServerResponse.setHeaders(COMMON_HEADERS)),
            Effect.catchTag('WorkspaceStoreError', error =>
              Effect.succeed(HttpServerResponse.empty({ status: error.code === 'not-found' ? 404 : 503 })),
            ),
          )
        }),
      })
    }),
  )
}
