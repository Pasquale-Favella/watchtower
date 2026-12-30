import type { DesignOperation, DesignScreen } from '@watchtower/shared/schemas/design'
import { describe, expect, it } from '@watchtower/test-support/effect'
import * as Effect from 'effect/Effect'
import * as Layer from 'effect/Layer'
import { TestClock } from 'effect/testing'
import { Window } from 'happy-dom'

import {
  type DesignEditor,
  type EditorState,
  EMPTY_STATE,
  makeDesignEditor,
} from '../src/renderer/features/design/editor/design-editor.js'
import { ensureKeys, layerOf, layerTree, openDocument } from '../src/renderer/features/design/editor/document.js'
import { applyEdits, type ScreenEdit } from '../src/renderer/features/design/editor/edits.js'
import {
  ScreenFiles,
  type ScreenWrite,
  ScreenWriteError,
} from '../src/renderer/features/design/editor/screen-session.js'

const window = new Window()
Object.assign(globalThis, { DOMParser: window.DOMParser, CSS: window.CSS })

const HTML = `<!doctype html><html><head><title>Cart</title></head><body>
  <main><h1>Your cart</h1><ul><li>Shirt</li><li>Tote</li></ul></main><button style="color: red; padding: 4px">Pay</button>
</body></html>`
const PAY = 'button-1'
const screenId = 's-1' as never
const recolour: ScreenEdit = { _tag: 'setStyle', key: PAY, styles: { color: 'blue' } }
const colourOf = (document: Document | null) => document && layerOf(document, PAY)?.style.color

describe('screen edits', () => {
  it('gives the same keys to two versions that share a structure', () => {
    const [first, second] = [openDocument(HTML), openDocument(HTML.replace('Your cart', 'Basket'))]
    expect(layerTree(first.body)[0]?.children.map(({ key }) => key)).toEqual(['h1-0-0', 'ul-0-1'])
    expect(layerOf(second, 'h1-0-0')?.textContent).toBe('Basket')
  })

  it('gives a copied element a key of its own', () => {
    const document = openDocument('<p data-el="a">One</p><p data-el="a">Two</p>')
    const keys = layerTree(document.body).map(({ key }) => key)
    expect(keys[0]).toBe('a')
    expect(new Set(keys).size).toBe(2)
    ensureKeys(document.body)
    expect(layerTree(document.body).map(({ key }) => key)).toEqual(keys)
  })

  it('takes every kind of edit back', () => {
    const document = openDocument(HTML)
    const before = document.body.innerHTML
    const undo = applyEdits(document, [
      recolour,
      { _tag: 'setAttribute', key: PAY, name: 'data-name', value: 'Pay button' },
      { _tag: 'setContent', key: 'h1-0-0', html: 'Basket' },
      { _tag: 'move', key: 'li-0-1-1', at: { parentKey: 'ul-0-1', beforeKey: 'li-0-1-0' } },
      { _tag: 'insert', at: { parentKey: null, beforeKey: PAY }, html: '<div data-el="new">New</div>' },
      { _tag: 'replace', key: 'main-0', html: '<section>Gone</section>' },
      { _tag: 'remove', key: 'new' },
      { _tag: 'remove', key: 'missing' },
    ])
    expect(document.body.innerHTML).not.toBe(before)
    applyEdits(document, undo)
    expect(document.body.innerHTML).toBe(before)
  })

  it('refuses to move an element into itself', () => {
    const document = openDocument(HTML)
    expect(
      applyEdits(document, [{ _tag: 'move', key: 'main-0', at: { parentKey: 'ul-0-1', beforeKey: null } }]),
    ).toEqual([])
  })
})

/** A server that keeps one screen. */
const makeFiles = () => {
  const versions = [HTML]
  const writes: ScreenWrite[] = []
  let failures = 0
  const layer = Layer.succeed(ScreenFiles, {
    newestVersion: () => Effect.sync(() => versions.length),
    html: (_, version) => Effect.sync(() => versions[version - 1] ?? ''),
    write: write =>
      Effect.suspend(() => {
        if (failures > 0) {
          failures -= 1
          return Effect.fail(new ScreenWriteError({ reason: 'unavailable', message: 'Down' }))
        }
        if (write.baseVersion !== versions.length)
          return Effect.fail(new ScreenWriteError({ reason: 'conflict', message: 'Newer' }))
        writes.push(write)
        return Effect.succeed(versions.push(write.html))
      }),
  })
  return {
    layer,
    versions,
    writes,
    failNext: (count: number) => {
      failures = count
    },
  }
}
type Files = ReturnType<typeof makeFiles>

const screen: DesignScreen = {
  id: screenId,
  pageId: 'page-1' as never,
  name: 'Cart',
  version: 1,
  x: 0,
  y: 0,
  width: 390,
  height: 844,
  status: 'draft',
  approvedVersion: null,
  thumbnailVersion: null,
  updatedAt: '2026-12-30T10:00:00.000Z',
}
const settle = TestClock.adjust('1 second')

const withEditor = <E>(
  use: (context: {
    readonly editor: DesignEditor
    readonly files: Files
    readonly state: () => EditorState
    readonly operations: DesignOperation[][]
  }) => Effect.Effect<void, E>,
) => {
  const files = makeFiles()
  const operations: DesignOperation[][] = []
  let state = EMPTY_STATE
  return Effect.gen(function* () {
    const editor = yield* makeDesignEditor({
      publish: next => {
        state = next
      },
      applyOperations: applied => Effect.sync(() => void operations.push([...applied])),
      report: () => undefined,
    })
    editor.follow([screen])
    editor.open(screen)
    yield* settle
    yield* use({ editor, files, state: () => state, operations })
  }).pipe(Effect.scoped, Effect.provide(files.layer))
}

describe('design editor', () => {
  it.effect('saves a stretch of edits as one version and undoes them one by one', () =>
    withEditor(({ editor, files, state }) =>
      Effect.gen(function* () {
        editor.edit(screenId, { label: 'Changed the colour', edits: [recolour] })
        editor.edit(screenId, { label: 'Deleted a layer', edits: [{ _tag: 'remove', key: 'h1-0-0' }] })
        expect(state()).toMatchObject({ saving: 'saving', undoLabel: 'Deleted a layer' })
        yield* settle
        expect(state().saving).toBe('saved')
        expect(files.writes).toMatchObject([{ baseVersion: 1, summary: '2 edits by hand', replacesBase: false }])

        editor.undo()
        editor.undo()
        expect(state()).toMatchObject({ undoLabel: null, redoLabel: 'Changed the colour' })
        expect(colourOf(editor.documentOf(screenId))).toBe('red')
        yield* settle
        expect(files.writes[1]).toMatchObject({ baseVersion: 2, replacesBase: true })
        editor.redo()
        expect(colourOf(editor.documentOf(screenId))).toBe('blue')
      }),
    ),
  )

  it.effect('applies an edit again over what an agent wrote first', () =>
    withEditor(({ editor, files, state }) =>
      Effect.gen(function* () {
        files.versions.push(HTML.replace('Your cart', 'Basket'))
        editor.edit(screenId, { label: 'Changed the colour', edits: [recolour] })
        yield* settle
        const newest = openDocument(files.versions.at(-1) ?? '')
        expect(files.writes).toMatchObject([{ baseVersion: 2 }])
        expect(colourOf(newest)).toBe('blue')
        expect(layerOf(newest, 'h1-0-0')?.textContent).toBe('Basket')
        expect(state().screens.get(screenId)?.load).toBe(1)
        editor.undo()
        expect(colourOf(editor.documentOf(screenId))).toBe('red')
      }),
    ),
  )

  it.effect('opens a version an agent wrote when nothing is unsaved', () =>
    withEditor(({ editor, files, state }) =>
      Effect.gen(function* () {
        files.versions.push(HTML.replace('Your cart', 'Basket'))
        editor.follow([{ ...screen, version: 2 }])
        yield* settle
        expect(layerOf(editor.documentOf(screenId) as Document, 'h1-0-0')?.textContent).toBe('Basket')
        expect(state().screens.get(screenId)?.load).toBe(1)
      }),
    ),
  )

  it.effect('saves again by itself after the server was away', () =>
    withEditor(({ editor, files, state }) =>
      Effect.gen(function* () {
        files.failNext(2)
        editor.edit(screenId, { label: 'Changed the colour', edits: [recolour] })
        yield* settle
        expect(state().saving).toBe('saving')
        yield* settle
        yield* settle
        expect(files.writes).toHaveLength(1)
        expect(state().saving).toBe('saved')
      }),
    ),
  )

  it.effect('saves what is left when the design closes', () => {
    let files: Files | null = null
    return withEditor(context =>
      Effect.sync(() => {
        files = context.files
        context.editor.edit(screenId, { label: 'Changed the colour', edits: [recolour] })
      }),
    ).pipe(Effect.andThen(Effect.sync(() => expect(files?.writes).toHaveLength(1))))
  })

  it.effect('undoes quick steps of one kind together, and moved screens too', () =>
    withEditor(({ editor, state, operations }) =>
      Effect.gen(function* () {
        for (const top of ['1px', '2px', '3px'])
          editor.edit(screenId, { label: 'Moved', edits: [{ _tag: 'setStyle', key: PAY, styles: { top } }] }, 'nudge')
        editor.undo()
        expect(layerOf(editor.documentOf(screenId) as Document, PAY)?.style.top).toBe('')
        expect(state().undoLabel).toBeNull()

        const move = (x: number): DesignOperation => ({ _tag: 'updateScreen', screenId, x })
        editor.changeDesign({ label: 'Moved a screen', operations: [move(50)], undo: [move(0)] })
        expect(state().placements.get(screenId)).toMatchObject({ x: 50, width: 390 })
        yield* settle
        editor.follow([{ ...screen, x: 50 }])
        expect(state().placements.size).toBe(0)
        editor.undo()
        yield* settle
        expect(operations).toEqual([[move(50)], [move(0)]])
      }),
    ),
  )
})
