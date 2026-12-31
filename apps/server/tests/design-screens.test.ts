import { WorkspaceDesigns, WorkspaceDesignsLive } from '@watchtower/core/application/commands/designs'
import { WorkspaceStore } from '@watchtower/core/ports/workspace-store'
import { IdGeneratorLive } from '@watchtower/infrastructure/platform/id-generator-live'
import { WorkspaceStoreLive } from '@watchtower/infrastructure/sqlite/workspace/workspace-store'
import { DesignFileError, DesignFiles } from '@watchtower/infrastructure/workspace/design-files'
import {
  type DesignChange,
  designFilesUrl,
  designFileUrl,
  designScreenUrl,
  designThumbnailUrl,
} from '@watchtower/shared/rpc/design'
import { describe, expect, it } from '@watchtower/test-support/effect'
import * as Effect from 'effect/Effect'
import * as Fiber from 'effect/Fiber'
import * as Layer from 'effect/Layer'
import * as Stream from 'effect/Stream'

import { DesignScreens } from '../src/transport/design-screens.js'
import { serveEndpoint } from '../src/transport/endpoint.js'

const tokens = { app: 'app-token', panel: 'panel-token', beacon: 'beacon-token', host: 'host-token' }
const projectId = 'p-1' as never
const screenId = 's-1' as never

const fontName = `${'a'.repeat(64)}.woff2`

const live = DesignScreens.layer.pipe(
  Layer.provide(
    Layer.mock(DesignFiles, {
      read: name =>
        name === fontName
          ? Effect.succeed(new Uint8Array([1, 2]))
          : Effect.fail(new DesignFileError({ code: 'not-found' })),
    }),
  ),
  Layer.provideMerge(WorkspaceDesignsLive),
  Layer.provideMerge(WorkspaceStoreLive({ filename: ':memory:' })),
  Layer.provide(IdGeneratorLive),
)

const createScreen = Effect.gen(function* () {
  const store = yield* WorkspaceStore
  const at = '2026-12-30T10:00:00.000Z'
  yield* store.registerProject({
    project: { id: projectId, name: 'Project', createdAt: at, updatedAt: at },
    mainCheckout: { id: 'co-1' as never, kind: 'directory', path: 'C:/one', createdAt: at },
  })
  const designs = yield* WorkspaceDesigns
  const { design, pages } = yield* designs.create({ projectId, name: 'Checkout' })
  return yield* designs.apply({
    designId: design.id,
    author: { _tag: 'user' },
    operations: [
      {
        _tag: 'addScreen',
        screenId,
        pageId: pages[0]?.id as never,
        name: 'Cart',
        x: 0,
        y: 0,
        width: 390,
        height: 844,
        html: '<p>Cart</p><script>alert(1)</script>',
        summary: 'First version',
      },
    ],
  })
})

const get = (url: string) => Effect.promise(() => fetch(url))

describe('design screens', () => {
  it.live('serves a version without script or network, only at the secret address', () =>
    Effect.gen(function* () {
      yield* createScreen
      const screens = yield* DesignScreens
      const port = yield* serveEndpoint({
        tokens,
        port: 0,
        serve: () => Effect.void,
        attachHost: () => Effect.void,
        page: screens.respond,
      })
      yield* screens.listening(port)
      const url = yield* screens.url

      const response = yield* get(designScreenUrl(url, screenId, 1))
      expect(yield* Effect.promise(() => response.text())).toContain('<p>Cart</p>')
      const policy = response.headers.get('content-security-policy')?.split('; ')
      expect(policy).toContain("default-src 'none'")
      expect(policy).toContain('sandbox')
      expect(policy?.some(rule => rule.startsWith('script-src'))).toBe(false)
      expect(response.headers.get('access-control-allow-origin')).toBeNull()

      const size = { width: 390, height: 844 }
      const image = designThumbnailUrl(url, { id: screenId, ...size }, 1)
      expect((yield* get(image)).status).toBe(404)
      const designs = yield* WorkspaceDesigns
      yield* designs.saveThumbnail({ screenId, version: 1, ...size, jpeg: 'AAEC' })
      const drawn = yield* get(image)
      expect(drawn.headers.get('content-type')).toBe('image/jpeg')
      expect(new Uint8Array(yield* Effect.promise(() => drawn.arrayBuffer()))).toEqual(new Uint8Array([0, 1, 2]))

      expect(policy).toContain(`font-src data: ${designFilesUrl(url)}`)
      const font = yield* get(designFileUrl(url, fontName))
      expect(font.headers.get('content-type')).toBe('font/woff2')
      expect(font.headers.get('access-control-allow-origin')).toBe('*')
      expect(font.headers.get('content-security-policy')).toContain('sandbox')
      expect((yield* get(designFileUrl(url, `${'b'.repeat(64)}.png`))).status).toBe(404)
      expect((yield* get(designFileUrl(url, '..%2fworkspace.db'))).status).toBe(404)

      expect((yield* get(designScreenUrl(url, screenId, 2))).status).toBe(404)
      expect((yield* get(`${url}/${screenId}/1/more`)).status).toBe(404)
      expect((yield* get(`http://127.0.0.1:${port}/design/guess/${screenId}/1`)).status).toBe(404)
      const posted = yield* Effect.promise(() => fetch(designScreenUrl(url, screenId, 1), { method: 'POST' }))
      expect(posted.status).toBe(404)
    }).pipe(Effect.scoped, Effect.provide(live)),
  )

  it.live('announces every change with its project and design', () =>
    Effect.gen(function* () {
      const designs = yield* WorkspaceDesigns
      const seen: DesignChange[] = []
      const reader = yield* designs.changes.pipe(
        Stream.take(3),
        Stream.runForEach(change => Effect.sync(() => seen.push(change))),
        Effect.forkChild({ startImmediately: true }),
      )
      const { design } = yield* createScreen
      yield* designs.remove(design.id)
      yield* designs.remove(design.id)
      yield* Fiber.join(reader)
      expect(seen).toEqual(Array.from({ length: 3 }, () => ({ projectId, designId: design.id })))
    }).pipe(Effect.provide(live)),
  )
})
