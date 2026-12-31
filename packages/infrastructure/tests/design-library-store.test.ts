import { WorkspaceStore } from '@watchtower/core/ports/workspace-store'
import {
  type DesignComponentContent,
  type DesignLibraryOperation,
  NO_TOKENS,
} from '@watchtower/shared/schemas/design-library'
import { describe, expect, it } from '@watchtower/test-support/effect'
import * as Effect from 'effect/Effect'

import { WorkspaceStoreLive } from '../src/sqlite/workspace/workspace-store.js'

const at = '2026-12-31T10:00:00.000Z'
const projectId = 'p-1' as never
const designId = 'd-1' as never
const pageId = 'page-1' as never
const screenId = 's-1' as never
const componentId = 'button' as never
const user = { _tag: 'user' } as const

type Store = WorkspaceStore['Service']

const content = (html: string): DesignComponentContent => ({
  html,
  css: '',
  properties: [{ _tag: 'variant', name: 'tone', options: ['main', 'quiet'], value: 'main' }],
})
const add: DesignLibraryOperation = {
  _tag: 'addComponent',
  componentId,
  name: 'Button',
  content: content('<b>One</b>'),
}
const change = (baseRevision: number): DesignLibraryOperation => ({
  _tag: 'writeComponent',
  componentId,
  baseRevision,
  content: content('<b>Two</b>'),
})
const tokens = (baseRevision: number, values: Record<string, string> = { light: '#fff' }): DesignLibraryOperation => ({
  _tag: 'writeTokens',
  baseRevision,
  tokens: { themes: ['light', 'dark'], tokens: [{ name: 'surface', kind: 'color', values }], fonts: [] },
})

const withLibrary = <A, E>(
  use: (
    store: Store,
    apply: (...operations: DesignLibraryOperation[]) => ReturnType<Store['applyDesignLibrary']>,
  ) => Effect.Effect<A, E>,
) =>
  Effect.gen(function* () {
    const store = yield* WorkspaceStore
    yield* store.registerProject({
      project: { id: projectId, name: 'Project', createdAt: at, updatedAt: at },
      mainCheckout: { id: 'co-1' as never, kind: 'directory', path: 'C:/one', createdAt: at },
    })
    yield* store.createDesign({ id: designId, projectId, name: 'Checkout', firstPageId: pageId, createdAt: at })
    return yield* use(store, (...operations) =>
      store.applyDesignLibrary({ projectId, author: user, operations, appliedAt: at }),
    )
  }).pipe(Effect.provide(WorkspaceStoreLive({ filename: ':memory:' })))

const drawn = (html: string) => ({
  _tag: 'addScreen' as const,
  screenId,
  pageId,
  name: 'Cart',
  x: 0,
  y: 0,
  width: 390,
  height: 844,
  html,
  summary: 'First version',
})
const applyDesign = (store: Store, operation: Parameters<Store['applyDesign']>[0]['operations'][number]) =>
  store.applyDesign({ designId, author: user, operations: [operation], appliedAt: at })

describe('design library store', () => {
  it.effect('starts empty, and keeps every revision of a component', () =>
    withLibrary((store, apply) =>
      Effect.gen(function* () {
        expect(yield* store.readDesignLibrary(projectId)).toEqual({
          projectId,
          tokenRevision: 0,
          tokenSameSince: 0,
          tokens: NO_TOKENS,
          components: [],
        })
        const { components } = yield* apply(add, change(1))
        expect(components).toMatchObject([{ name: 'Button', revision: 2, useCount: 0, outdatedCount: 0 }])
        expect(yield* store.readDesignComponent({ componentId, revision: 1 })).toEqual(content('<b>One</b>'))
        expect((yield* store.readDesignComponent({ componentId, revision: 2 })).html).toBe('<b>Two</b>')
      }),
    ),
  )

  it.effect('refuses a write over a newer revision, and applies all or nothing', () =>
    withLibrary((store, apply) =>
      Effect.gen(function* () {
        yield* apply(tokens(0), add)
        expect((yield* Effect.flip(apply(tokens(0)))).code).toBe('stale-request')
        expect((yield* Effect.flip(apply(tokens(1), change(7)))).code).toBe('stale-request')
        expect((yield* Effect.flip(apply(add))).code).toBe('command-conflict')
        expect(yield* store.readDesignLibrary(projectId)).toMatchObject({ tokenRevision: 1 })
      }),
    ),
  )

  it.effect('refuses tokens that could leave their declaration or have no first value', () =>
    withLibrary((_, apply) =>
      Effect.gen(function* () {
        const refused: readonly Record<string, string>[] = [
          { light: 'red;}body{display:none' },
          { light: '</style>' },
          { dark: '#000' },
          { light: 'red', blue: 'red' },
          { light: '0 1px 2px rgb(0 0 0' },
          { light: '0 1px 2px red /* soft' },
          { light: '"Inter' },
        ]
        for (const values of refused) expect((yield* Effect.flip(apply(tokens(0, values)))).code).toBe('invalid-data')
      }),
    ),
  )

  it.effect('knows since when the tokens look the same', () =>
    withLibrary((_, apply) =>
      Effect.gen(function* () {
        const same = (operation: DesignLibraryOperation) =>
          Effect.map(apply(operation), ({ tokenSameSince }) => tokenSameSince)
        expect(yield* same(tokens(0))).toBe(0)
        expect(yield* same(tokens(1, { light: '#fff', dark: '#fff' }))).toBe(0)
        expect(yield* same(tokens(2, { light: '#fff', dark: '#000' }))).toBe(3)
        expect(yield* same({ _tag: 'writeTokens', baseRevision: 3, tokens: NO_TOKENS })).toBe(4)
      }),
    ),
  )

  it.effect('keeps what properties are called apart from the revisions, until one is gone', () =>
    withLibrary((_, apply) =>
      Effect.gen(function* () {
        const rename = (option: string | null, label: string) =>
          ({ _tag: 'renameProperty', componentId, property: 'tone', option, label }) as const
        const withTone = {
          ...content('<b>One</b>'),
          properties: [{ _tag: 'variant' as const, name: 'tone', options: ['default', 'quiet'], value: 'default' }],
        }
        yield* apply({ ...add, content: withTone }, rename(null, 'mood'), rename('quiet', 'calm'), rename('gone', 'x'))
        const { components } = yield* apply(rename('default', 'plain'))
        expect(components).toMatchObject([
          { revision: 1, labels: { tone: 'mood', 'tone=quiet': 'calm', 'tone=default': 'plain' } },
        ])
        const next = { ...withTone, properties: [{ ...withTone.properties[0], options: ['default'] }] }
        const after = yield* apply({ _tag: 'writeComponent', componentId, baseRevision: 1, content: next as never })
        expect(after.components[0]?.labels).toEqual({ tone: 'mood', 'tone=default': 'plain' })
      }),
    ),
  )

  it.effect('knows which screens use what, from which revision', () =>
    withLibrary((store, apply) =>
      Effect.gen(function* () {
        yield* apply(add, tokens(0))
        const instance = '<b data-component="button:1">Pay</b>'
        yield* applyDesign(
          store,
          drawn(`<style data-design-tokens="1"></style>${instance}${instance}<i data-component="gone:3"></i>`),
        )
        const { components } = yield* apply(change(1))
        expect(components).toMatchObject([{ useCount: 2, outdatedCount: 2 }])
        expect(yield* store.listDesignLibraryUses(projectId)).toEqual([
          { designId, screenId, componentId: null, revision: 1, count: 1 },
          { designId, screenId, componentId, revision: 1, count: 2 },
        ])

        yield* applyDesign(store, {
          _tag: 'writeScreen',
          screenId,
          baseVersion: 1,
          html: instance.replace(':1', ':2'),
          summary: 'Updated',
        })
        expect((yield* store.readDesignLibrary(projectId)).components).toMatchObject([
          { useCount: 1, outdatedCount: 0 },
        ])
        yield* applyDesign(store, { _tag: 'restoreVersion', screenId, baseVersion: 2, version: 1 })
        expect((yield* store.readDesignLibrary(projectId)).components).toMatchObject([
          { useCount: 2, outdatedCount: 2 },
        ])

        const button = { componentId, revision: 2 }
        yield* apply({ _tag: 'removeComponent', componentId })
        expect((yield* store.readDesignLibrary(projectId)).components).toEqual([])
        // Other components may hold it.
        expect((yield* store.readDesignComponent(button)).html).toBe('<b>Two</b>')
        expect((yield* Effect.flip(apply(change(2)))).code).toBe('not-found')
        expect(yield* store.listDesignLibraryUses(projectId)).toMatchObject([{ componentId: null }])
        expect(yield* store.readDesignScreenHtml({ screenId, version: 3 })).toContain('Pay')
      }),
    ),
  )
})
