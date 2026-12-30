import { randomBytes } from 'node:crypto'

import { WorkspaceDesigns } from '@watchtower/core/application/commands/designs'
import { designScreenVersionRefSchema } from '@watchtower/shared/schemas/design'
import * as Context from 'effect/Context'
import * as Deferred from 'effect/Deferred'
import * as Effect from 'effect/Effect'
import * as HttpServerResponse from 'effect/http/HttpServerResponse'
import * as Layer from 'effect/Layer'
import * as Option from 'effect/Option'
import * as Schema from 'effect/Schema'

const decodeRef = Schema.decodeUnknownOption(designScreenVersionRefSchema)

/** Agents and imported files write screens: they get no script, no network, and an origin of their own. */
const SCREEN_POLICY = {
  'content-security-policy': [
    "default-src 'none'",
    "style-src 'unsafe-inline'",
    'img-src data:',
    'font-src data:',
    "form-action 'none'",
    "base-uri 'none'",
    'sandbox',
  ].join('; '),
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
      const root = `/design/${randomBytes(32).toString('base64url')}`
      const port = yield* Deferred.make<number>()
      return DesignScreens.of({
        url: Effect.map(Deferred.await(port), value => `http://127.0.0.1:${value}${root}`),
        listening: value => Effect.asVoid(Deferred.succeed(port, value)),
        respond: Effect.fn('DesignScreens.respond')(function* (pathname) {
          if (!pathname.startsWith(`${root}/`)) return null
          const [screenId, version, kind, ...rest] = pathname.slice(root.length + 1).split('/')
          const ref = decodeRef({ screenId, version: Number(version) })
          if (Option.isNone(ref) || rest.length > 0 || (kind !== undefined && kind !== 'thumbnail')) return null
          const body =
            kind === undefined
              ? Effect.map(designs.html(ref.value), html =>
                  HttpServerResponse.html(html).pipe(HttpServerResponse.setHeaders(SCREEN_POLICY)),
                )
              : Effect.map(designs.thumbnail(ref.value), webp =>
                  HttpServerResponse.uint8Array(Buffer.from(webp, 'base64'), { contentType: 'image/webp' }),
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
