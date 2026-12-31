import { WorkspaceStore } from '@watchtower/core/ports/workspace-store'
import type { ApplyDesignCommand, DesignOperation } from '@watchtower/shared/schemas/design'
import { describe, expect, it } from '@watchtower/test-support/effect'
import * as Effect from 'effect/Effect'

import { WorkspaceStoreLive } from '../src/sqlite/workspace/workspace-store.js'

const ts = '2026-12-30T10:00:00.000Z'
const later = '2026-12-30T10:05:00.000Z'
const projectId = 'p-1' as never
const designId = 'd-1' as never
const pageId = 'page-1' as never
const screenId = 's-1' as never
const user = { _tag: 'user' } as const
const agent = { _tag: 'agent', name: 'Designer' } as const

type Store = WorkspaceStore['Service']

const withDesign = <A, E>(use: (store: Store) => Effect.Effect<A, E>) =>
  Effect.gen(function* () {
    const store = yield* WorkspaceStore
    yield* store.registerProject({
      project: { id: projectId, name: 'Project', createdAt: ts, updatedAt: ts },
      mainCheckout: { id: 'co-1' as never, kind: 'directory', path: 'C:/one', createdAt: ts },
    })
    yield* store.createDesign({ id: designId, projectId, name: 'Checkout', firstPageId: pageId, createdAt: ts })
    return yield* use(store)
  }).pipe(Effect.provide(WorkspaceStoreLive({ filename: ':memory:' })))

const apply = (
  store: Store,
  operations: readonly DesignOperation[],
  author: ApplyDesignCommand['author'] = user,
  appliedAt = later,
) => store.applyDesign({ designId, author, operations, appliedAt })

const screen = (id: string, name = id): DesignOperation => ({
  _tag: 'addScreen',
  screenId: id as never,
  pageId,
  name,
  x: 0,
  y: 0,
  width: 390,
  height: 844,
  html: `<p>${name}</p>`,
  summary: 'First version',
})
const write = (baseVersion: number, html: string): DesignOperation => ({
  _tag: 'writeScreen',
  screenId,
  baseVersion,
  html,
  summary: 'New copy',
})
const status = (
  next: 'draft' | 'review' | 'approved' | 'implemented',
  baseVersion = 1,
  width = 390,
): DesignOperation => ({
  _tag: 'setStatus',
  screenId,
  baseVersion,
  width,
  height: 844,
  status: next,
})

describe('designs store', () => {
  it.effect('creates a design with one page, once per id', () =>
    withDesign(store =>
      Effect.gen(function* () {
        const again = yield* store.createDesign({
          id: designId,
          projectId,
          name: 'Other',
          firstPageId: 'page-9' as never,
          createdAt: later,
        })
        expect(again.design).toMatchObject({ name: 'Checkout' })
        expect(again.pages).toEqual([{ id: pageId, name: 'Page 1' }])
        const missing = yield* Effect.flip(
          store.createDesign({
            id: 'd-2' as never,
            projectId: 'p-none' as never,
            name: 'X',
            firstPageId: 'page-2' as never,
            createdAt: ts,
          }),
        )
        expect(missing.code).toBe('not-found')
      }),
    ),
  )

  it.effect('writes versions and refuses a write over a newer one', () =>
    withDesign(store =>
      Effect.gen(function* () {
        yield* apply(store, [screen('s-1')])
        const written = yield* apply(store, [write(1, '<p>two</p>')], agent)
        expect(written.screens[0]).toMatchObject({ version: 2, updatedAt: later })
        expect((yield* Effect.flip(apply(store, [write(1, '<p>old</p>')]))).code).toBe('stale-request')

        yield* apply(store, [{ _tag: 'restoreVersion', screenId, baseVersion: 2, version: 1 }])
        expect(yield* store.readDesignScreenHtml({ screenId, version: 3 })).toBe('<p>s-1</p>')
        expect(yield* store.listDesignScreenVersions(screenId)).toEqual([
          { number: 3, author: user, summary: 'Restored version 1', createdAt: later },
          { number: 2, author: agent, summary: 'New copy', createdAt: later },
          { number: 1, author: user, summary: 'First version', createdAt: later },
        ])
      }),
    ),
  )

  it.effect('lets a stretch of edits take one place in the history', () =>
    withDesign(store =>
      Effect.gen(function* () {
        const edit = (baseVersion: number): DesignOperation => ({
          ...(write(baseVersion, `<p>${baseVersion}</p>`) as Extract<DesignOperation, { _tag: 'writeScreen' }>),
          replacesBase: true,
        })
        const numbers = Effect.map(store.listDesignScreenVersions(screenId), versions =>
          versions.map(({ number }) => number),
        )
        yield* apply(store, [screen('s-1'), write(1, '<p>two</p>'), edit(2), edit(3)])
        expect(yield* numbers).toEqual([4, 1])

        yield* apply(store, [status('approved', 4), edit(4)])
        yield* apply(store, [write(5, '<p>agent</p>')], agent)
        yield* apply(store, [edit(6)])
        expect(yield* numbers).toEqual([7, 6, 5, 4, 1])
      }),
    ),
  )

  it.effect('applies all operations or none', () =>
    withDesign(store =>
      Effect.gen(function* () {
        const failed = yield* Effect.flip(apply(store, [screen('s-1'), write(7, 'x')]))
        expect(failed.code).toBe('stale-request')
        const detail = yield* store.readDesign(designId)
        expect(detail.screens).toEqual([])
        expect(detail.design.updatedAt).toBe(ts)
      }),
    ),
  )

  it.effect('counts what waits for the user and what changed after approval', () =>
    withDesign(store =>
      Effect.gen(function* () {
        yield* apply(store, [screen('s-1'), screen('s-2'), screen('s-3'), screen('s-4'), status('review')])
        expect((yield* Effect.flip(apply(store, [status('approved')], agent))).code).toBe('invalid-transition')
        expect((yield* store.listDesigns(projectId))[0]).toMatchObject({ screenCount: 4, reviewCount: 1 })

        yield* apply(store, [status('approved')])
        expect((yield* store.listDesigns(projectId))[0]).toMatchObject({ approvedCount: 1, changedCount: 0 })
        yield* apply(store, [write(1, '<p>two</p>')], agent)
        const [summary] = yield* store.listDesigns(projectId)
        expect(summary).toMatchObject({ approvedCount: 0, changedCount: 1 })
        expect(summary?.cover.map(item => item.id)).toEqual(['s-1', 's-2', 's-3'])
      }),
    ),
  )

  it.effect('approves and restores only over the version the author saw', () =>
    withDesign(store =>
      Effect.gen(function* () {
        yield* apply(store, [screen('s-1')])
        yield* apply(store, [write(1, '<p>two</p>')], agent)
        expect((yield* Effect.flip(apply(store, [status('approved', 1)]))).code).toBe('stale-request')
        const restore: DesignOperation = { _tag: 'restoreVersion', screenId, baseVersion: 1, version: 1 }
        expect((yield* Effect.flip(apply(store, [restore]))).code).toBe('stale-request')
        const approved = yield* apply(store, [status('approved', 2)])
        expect(approved.screens[0]).toMatchObject({ status: 'approved', approvedVersion: 2 })
      }),
    ),
  )

  it.effect('sends an approved screen back to review when an agent resizes it', () =>
    withDesign(store =>
      Effect.gen(function* () {
        const resize = (width: number): DesignOperation => ({ _tag: 'updateScreen', screenId, width })
        yield* apply(store, [screen('s-1'), status('approved')])
        expect((yield* apply(store, [resize(400)])).screens[0]?.status).toBe('approved')
        expect((yield* apply(store, [resize(1440)], agent)).screens[0]?.status).toBe('review')
      }),
    ),
  )

  it.effect('refuses an approval of a size the user has not seen', () =>
    withDesign(store =>
      Effect.gen(function* () {
        yield* apply(store, [screen('s-1')])
        yield* apply(store, [{ _tag: 'updateScreen', screenId, width: 1440 }], agent)
        expect((yield* Effect.flip(apply(store, [status('approved')]))).code).toBe('stale-request')
        expect((yield* apply(store, [status('approved', 1, 1440)])).screens[0]?.status).toBe('approved')
      }),
    ),
  )

  it.effect('takes the HTML of one change by its encoded size', () =>
    withDesign(store =>
      Effect.gen(function* () {
        yield* apply(store, [screen('s-1')])
        yield* apply(store, [write(1, 'a'.repeat(800_000))])
        expect((yield* Effect.flip(apply(store, [write(2, '画'.repeat(400_000))]))).code).toBe('invalid-data')
        const half = 'a'.repeat(500_000)
        expect((yield* Effect.flip(apply(store, [write(2, half), write(3, half)]))).code).toBe('invalid-data')
      }),
    ),
  )

  it.effect('removes a page with its screens and keeps the last one', () =>
    withDesign(store =>
      Effect.gen(function* () {
        const second = 'page-2' as never
        yield* apply(store, [
          { _tag: 'addPage', pageId: second, name: 'Archive' },
          screen('s-1'),
          { _tag: 'updateScreen', screenId, pageId: second, x: 40 },
        ])
        const removed = yield* apply(store, [{ _tag: 'removePage', pageId: second }])
        expect(removed.pages.map(page => page.id)).toEqual([pageId])
        expect(removed.screens).toEqual([])
        expect((yield* Effect.flip(store.readDesignScreenHtml({ screenId, version: 1 }))).code).toBe('not-found')
        expect((yield* Effect.flip(apply(store, [{ _tag: 'removePage', pageId }]))).code).toBe('invalid-transition')
      }),
    ),
  )

  it.effect('refuses a screen of another design', () =>
    withDesign(store =>
      Effect.gen(function* () {
        const other = 'd-2' as never
        yield* store.createDesign({ id: other, projectId, name: 'B', firstPageId: 'page-b' as never, createdAt: ts })
        yield* apply(store, [screen('s-1')])
        const error = yield* Effect.flip(
          store.applyDesign({ designId: other, author: user, operations: [write(1, 'x')], appliedAt: later }),
        )
        expect(error.code).toBe('not-found')
      }),
    ),
  )

  it.effect('deletes a design and tells which project it was in', () =>
    withDesign(store =>
      Effect.gen(function* () {
        yield* apply(store, [screen('s-1')])
        expect(yield* store.deleteDesign(designId)).toBe(projectId)
        expect(yield* store.deleteDesign(designId)).toBeNull()
        expect(yield* store.listDesigns(projectId)).toEqual([])
        expect((yield* Effect.flip(store.readDesignScreenHtml({ screenId, version: 1 }))).code).toBe('not-found')
      }),
    ),
  )

  it.effect('keeps one image per screen, dropped when the screen changes size', () =>
    withDesign(store =>
      Effect.gen(function* () {
        yield* apply(store, [screen('s-1'), screen('s-2')])
        const missing = () =>
          Effect.map(store.listMissingDesignThumbnails(designId), screens => screens.map(({ id }) => id))
        const image = { screenId, version: 1, width: 390, height: 844, jpeg: 'AAAA' }
        const shown = () => Effect.map(store.readDesign(designId), design => design.screens[0]?.thumbnailVersion)
        expect(yield* missing()).toEqual(['s-1', 's-2'])

        yield* store.saveDesignThumbnail({ ...image, width: 1440 })
        expect(yield* shown()).toBeNull()
        yield* store.saveDesignThumbnail(image)
        expect(yield* missing()).toEqual(['s-2'])
        expect(yield* store.readDesignThumbnail({ screenId, version: 1 })).toBe('AAAA')

        yield* apply(store, [write(1, '<p>Two</p>')])
        expect(yield* missing()).toEqual(['s-1', 's-2'])
        expect(yield* shown()).toBe(1)
        yield* store.saveDesignThumbnail({ ...image, version: 2, jpeg: 'BBBB' })
        expect((yield* Effect.flip(store.readDesignThumbnail({ screenId, version: 1 }))).code).toBe('not-found')

        yield* apply(store, [{ _tag: 'updateScreen', screenId, width: 400 }])
        expect(yield* shown()).toBeNull()
      }),
    ),
  )
})
