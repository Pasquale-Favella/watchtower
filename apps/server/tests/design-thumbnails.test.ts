import { WorkspaceDesigns, WorkspaceDesignsLive } from '@watchtower/core/application/commands/designs'
import { WorkspaceStore } from '@watchtower/core/ports/workspace-store'
import { IdGeneratorLive } from '@watchtower/infrastructure/platform/id-generator-live'
import { WorkspaceStoreLive } from '@watchtower/infrastructure/sqlite/workspace/workspace-store'
import { HostCapabilityError } from '@watchtower/shared/rpc/host'
import { describe, expect, it } from '@watchtower/test-support/effect'
import * as Effect from 'effect/Effect'
import * as Layer from 'effect/Layer'

import { HostCapabilities } from '../src/host/host-capabilities.js'
import { DesignScreens } from '../src/transport/design-screens.js'
import { DesignThumbnails } from '../src/workspace/design-thumbnails.js'

const projectId = 'p-1' as never
const COUNT = 30

const withThumbnails = (capture: HostCapabilities['Service']['captureDesignScreen']) =>
  DesignThumbnails.layer.pipe(
    Layer.provideMerge(DesignScreens.layer),
    Layer.provideMerge(WorkspaceDesignsLive),
    Layer.provideMerge(WorkspaceStoreLive({ filename: ':memory:' })),
    Layer.provide(IdGeneratorLive),
    Layer.provide(Layer.mock(HostCapabilities, { captureDesignScreen: capture })),
  )

const createDesign = Effect.gen(function* () {
  const store = yield* WorkspaceStore
  const at = '2026-12-30T10:00:00.000Z'
  yield* store.registerProject({
    project: { id: projectId, name: 'Project', createdAt: at, updatedAt: at },
    mainCheckout: { id: 'co-1' as never, kind: 'directory', path: 'C:/one', createdAt: at },
  })
  const designs = yield* WorkspaceDesigns
  yield* (yield* DesignScreens).listening(4000)
  const { design, pages } = yield* designs.create({ projectId, name: 'Checkout' })
  yield* designs.apply({
    designId: design.id,
    author: { _tag: 'user' },
    operations: Array.from({ length: COUNT }, (_, index) => ({
      _tag: 'addScreen' as const,
      screenId: `s-${index}` as never,
      pageId: pages[0]?.id as never,
      name: `Screen ${index}`,
      x: 0,
      y: 0,
      width: 390,
      height: 844,
      html: '<p>Cart</p>',
      summary: 'First version',
    })),
  })
  return design.id
})

const drawnCount = (designId: never) =>
  Effect.flatMap(WorkspaceDesigns, designs => designs.read(designId)).pipe(
    Effect.map(({ screens }) => screens.filter(screen => screen.thumbnailVersion !== null).length),
  )

const waitForDrawn = (designId: never, count: number) =>
  Effect.gen(function* () {
    while ((yield* drawnCount(designId)) < count) yield* Effect.sleep('5 millis')
  }).pipe(Effect.timeout('5 seconds'))

describe('design thumbnails', () => {
  it.live('draws every screen, and tries one that fails only once', () => {
    const asked: string[] = []
    return Effect.gen(function* () {
      const designId = (yield* createDesign) as never
      yield* waitForDrawn(designId, COUNT - 1)
      yield* (yield* DesignThumbnails).request(designId)
      yield* Effect.sleep('30 millis')
      expect(yield* drawnCount(designId)).toBe(COUNT - 1)
      expect(asked).toHaveLength(COUNT)
      expect(new Set(asked).size).toBe(COUNT)
    }).pipe(
      Effect.provide(
        withThumbnails(({ url }) => {
          asked.push(url)
          return url.includes('/s-3/')
            ? Effect.fail(new HostCapabilityError({ code: 'failed' }))
            : Effect.succeed('AAAA')
        }),
      ),
    )
  })

  it.live('tries again on the next request when no shell was attached', () => {
    let attached = false
    return Effect.gen(function* () {
      const designId = (yield* createDesign) as never
      yield* Effect.sleep('30 millis')
      expect(yield* drawnCount(designId)).toBe(0)
      attached = true
      yield* (yield* DesignThumbnails).request(designId)
      yield* waitForDrawn(designId, COUNT)
    }).pipe(
      Effect.provide(
        withThumbnails(() =>
          Effect.suspend(() =>
            attached ? Effect.succeed('AAAA') : Effect.fail(new HostCapabilityError({ code: 'unavailable' })),
          ),
        ),
      ),
    )
  })
})
