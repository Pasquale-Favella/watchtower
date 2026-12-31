import { WorkspaceDesigns, WorkspaceDesignsLive } from '@watchtower/core/application/commands/designs'
import { WorkspaceStore } from '@watchtower/core/ports/workspace-store'
import { IdGeneratorLive } from '@watchtower/infrastructure/platform/id-generator-live'
import { WorkspaceStoreLive } from '@watchtower/infrastructure/sqlite/workspace/workspace-store'
import { DesignFiles } from '@watchtower/infrastructure/workspace/design-files'
import { HostCapabilityError } from '@watchtower/shared/rpc/host'
import type { DesignId, DesignOperation, DesignPageId } from '@watchtower/shared/schemas/design'
import { describe, expect, it } from '@watchtower/test-support/effect'
import * as Deferred from 'effect/Deferred'
import * as Effect from 'effect/Effect'
import * as Fiber from 'effect/Fiber'
import * as Layer from 'effect/Layer'
import * as Stream from 'effect/Stream'
import { TestClock } from 'effect/testing'

import { HostCapabilities } from '../src/host/host-capabilities.js'
import { DesignScreens } from '../src/transport/design-screens.js'
import { DesignThumbnails } from '../src/workspace/design-thumbnails.js'

const projectId = 'p-1' as never
/** More than one batch. */
const COUNT = 80

const withThumbnails = (capture: HostCapabilities['Service']['captureDesignScreen']) =>
  DesignThumbnails.layer.pipe(
    Layer.provideMerge(DesignScreens.layer),
    Layer.provide(Layer.mock(DesignFiles, {})),
    Layer.provideMerge(WorkspaceDesignsLive),
    Layer.provideMerge(WorkspaceStoreLive({ filename: ':memory:' })),
    Layer.provide(IdGeneratorLive),
    Layer.provide(Layer.mock(HostCapabilities, { captureDesignScreen: capture })),
  )

const screen = (id: string, pageId: DesignPageId): DesignOperation => ({
  _tag: 'addScreen',
  screenId: id as never,
  pageId,
  name: id,
  x: 0,
  y: 0,
  width: 390,
  height: 844,
  html: '<p>Cart</p>',
  summary: 'First version',
})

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
  const pageId = pages[0]?.id as DesignPageId
  yield* designs.apply({
    designId: design.id,
    author: { _tag: 'user' },
    operations: Array.from({ length: COUNT }, (_, index) => screen(`s-${index}`, pageId)),
  })
  return { designId: design.id, pageId }
})

const addScreen = (designId: DesignId, pageId: DesignPageId, id: string) =>
  Effect.flatMap(WorkspaceDesigns, designs =>
    designs.apply({ designId, author: { _tag: 'user' }, operations: [screen(id, pageId)] }),
  )

const drawnCount = (designId: DesignId) =>
  Effect.flatMap(WorkspaceDesigns, designs => designs.read(designId)).pipe(
    Effect.map(({ screens }) => screens.filter(({ thumbnailVersion }) => thumbnailVersion !== null).length),
  )

/** Ends with the change that announces the last of `count` images. */
const whenDrawn = (count: number) =>
  Effect.flatMap(WorkspaceDesigns, designs =>
    designs.changes.pipe(
      Stream.mapEffect(({ designId }) => (designId === null ? Effect.succeed(0) : drawnCount(designId))),
      Stream.takeUntil(drawn => drawn === count),
      Stream.runDrain,
      Effect.forkChild({ startImmediately: true }),
    ),
  )

describe('design thumbnails', () => {
  it.live('draws every screen, and tries one that fails only once', () => {
    const asked: string[] = []
    return Effect.gen(function* () {
      const drawn = yield* whenDrawn(COUNT - 1)
      const { designId, pageId } = yield* createDesign
      yield* Fiber.join(drawn)
      const drawnLater = yield* whenDrawn(COUNT)
      yield* addScreen(designId, pageId, 'later')
      yield* Fiber.join(drawnLater)
      expect(asked).toHaveLength(COUNT + 1)
      expect(new Set(asked).size).toBe(COUNT + 1)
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

  it.live('goes on after a batch in which no screen could be drawn', () =>
    Effect.gen(function* () {
      const drawn = yield* whenDrawn(COUNT - 50)
      yield* createDesign
      yield* Fiber.join(drawn)
    }).pipe(
      Effect.provide(
        withThumbnails(({ url }) =>
          Number(url.split('/').at(-2)?.slice(2)) < 50
            ? Effect.fail(new HostCapabilityError({ code: 'failed' }))
            : Effect.succeed('AAAA'),
        ),
      ),
    ),
  )

  it.effect('tries failed screens again by itself, waiting twice as long after each failure', () => {
    let asked = 0
    let broken = true
    const rounds = [Deferred.makeUnsafe<boolean>(), Deferred.makeUnsafe<boolean>()] as const
    return Effect.gen(function* () {
      yield* createDesign
      yield* Deferred.await(rounds[0])
      yield* TestClock.adjust('31 seconds')
      yield* Deferred.await(rounds[1])
      yield* TestClock.adjust('50 seconds')
      expect(asked).toBe(2 * COUNT)
      broken = false
      const drawn = yield* whenDrawn(COUNT)
      yield* TestClock.adjust('11 seconds')
      yield* Fiber.join(drawn)
    }).pipe(
      Effect.provide(
        withThumbnails(() =>
          Effect.suspend(() => {
            if (!broken) return Effect.succeed('AAAA')
            asked += 1
            if (asked % COUNT === 0) Deferred.doneUnsafe(rounds[asked / COUNT - 1] ?? rounds[1], Effect.succeed(true))
            return Effect.fail(new HostCapabilityError({ code: 'failed' }))
          }),
        ),
      ),
    )
  })

  it.effect('takes a screen as blank only after it showed nothing twice', () => {
    const asked: boolean[] = []
    const codes = ['failed', 'blank', 'blank'] as const
    const refused = codes.map(() => Deferred.makeUnsafe<boolean>())
    return Effect.gen(function* () {
      yield* createDesign
      const drawn = yield* whenDrawn(COUNT)
      for (const [index, round] of refused.entries()) {
        yield* Deferred.await(round)
        yield* TestClock.adjust(`${30 * 2 ** index + 1} seconds`)
      }
      yield* Fiber.join(drawn)
      expect(asked).toEqual([false, false, false, true])
    }).pipe(
      Effect.provide(
        withThumbnails(({ url, acceptBlank }) =>
          Effect.suspend(() => {
            if (!url.includes('/s-3/')) return Effect.succeed('AAAA')
            const round = asked.push(acceptBlank) - 1
            const [code, done] = [codes[round], refused[round]]
            if (!code || !done) return Effect.succeed('AAAA')
            Deferred.doneUnsafe(done, Effect.succeed(true))
            return Effect.fail(new HostCapabilityError({ code }))
          }),
        ),
      ),
    )
  })

  it.live('draws the named screens first', () => {
    const asked: string[] = []
    let attached = false
    return Effect.gen(function* () {
      const { designId } = yield* createDesign
      attached = true
      const drawn = yield* whenDrawn(COUNT)
      yield* (yield* DesignThumbnails).request(designId, ['s-70' as never, 's-64' as never])
      yield* Fiber.join(drawn)
      expect(asked.slice(0, 2).toSorted()).toEqual(['s-64', 's-70'])
    }).pipe(
      Effect.provide(
        withThumbnails(({ url }) =>
          Effect.suspend(() => {
            if (!attached) return Effect.fail(new HostCapabilityError({ code: 'unavailable' }))
            asked.push(url.split('/').at(-2) ?? '')
            return Effect.succeed('AAAA')
          }),
        ),
      ),
    )
  })

  it.live('tries again on the next request when no shell was attached', () => {
    const asked = Deferred.makeUnsafe<boolean>()
    let attached = false
    return Effect.gen(function* () {
      const { designId } = yield* createDesign
      yield* Deferred.await(asked)
      expect(yield* drawnCount(designId)).toBe(0)
      attached = true
      const drawn = yield* whenDrawn(COUNT)
      yield* (yield* DesignThumbnails).request(designId)
      yield* Fiber.join(drawn)
    }).pipe(
      Effect.provide(
        withThumbnails(() =>
          Effect.suspend(() =>
            attached
              ? Effect.succeed('AAAA')
              : Effect.andThen(
                  Deferred.succeed(asked, true),
                  Effect.fail(new HostCapabilityError({ code: 'unavailable' })),
                ),
          ),
        ),
      ),
    )
  })
})
