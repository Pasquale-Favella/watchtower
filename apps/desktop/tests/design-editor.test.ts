import type { DesignOperation, DesignScreen } from '@watchtower/shared/schemas/design'
import { describe, expect, it } from '@watchtower/test-support/effect'
import * as Duration from 'effect/Duration'
import * as Effect from 'effect/Effect'
import * as Layer from 'effect/Layer'
import { TestClock } from 'effect/testing'
import { Window } from 'happy-dom'

import { heightStep } from '../src/renderer/features/design/editor/canvas-commands.js'
import {
  type DesignEditor,
  type EditorState,
  EMPTY_STATE,
  makeDesignEditor,
  type Unsaved,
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

  it('puts an element back among the words beside it', () => {
    const document = openDocument(
      '<button data-el="b"><svg data-el="i"></svg> Save <img data-el="a"> or <img data-el="c"> not</button>',
    )
    const before = document.body.innerHTML
    const undo = applyEdits(document, [
      { _tag: 'remove', key: 'i' },
      { _tag: 'move', key: 'a', at: { parentKey: 'b', beforeKey: null } },
      { _tag: 'remove', key: 'c' },
    ])
    // Parsing joins the texts that a removal leaves side by side.
    const reopened = openDocument(document.body.innerHTML)
    for (const copy of [document, reopened]) {
      applyEdits(copy, undo)
      expect(copy.body.innerHTML).toBe(before)
    }
  })

  it('keeps words whole when the text beside a place changed', () => {
    const [first, second] = ['Save', 'Save changes'].map(words =>
      openDocument(`<button data-el="b"><i data-el="i"></i> ${words}</button>`),
    )
    const [copy] = applyEdits(first as Document, [{ _tag: 'remove', key: 'i' }])
    applyEdits(second as Document, [{ _tag: 'remove', key: 'i' }])
    applyEdits(second as Document, [copy as ScreenEdit], false)
    expect(second?.body.textContent).toBe(' Save changes')
    expect([...(second?.querySelector('button')?.childNodes ?? [])].filter(node => node.nodeType === 3)).toHaveLength(1)
  })

  it('names new elements without renaming the others, the same in every copy', () => {
    const html = '<p>New</p><p data-el="p-0">First</p><p data-el="p-0">Second</p>'
    const keys = () => layerTree(openDocument(html).body).map(({ key }) => key)
    expect(keys()).toEqual(['p-0_2', 'p-0', 'p-2'])
    expect(keys()).toEqual(keys())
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
  let refusal: ScreenWriteError['reason'] = 'unavailable'
  let losesAnswer = false
  let breaks = false
  let unreadable = false
  let writeTime: Duration.Input = 0
  const writes: ScreenWrite[] = []
  let failures = 0
  const layer = Layer.succeed(ScreenFiles, {
    newestVersion: () => Effect.sync(() => versions.length),
    html: (_, version) =>
      Effect.suspend(() =>
        unreadable
          ? Effect.fail(new ScreenWriteError({ reason: 'unavailable', message: 'Down' }))
          : Effect.succeed(versions[version - 1] ?? ''),
      ),
    write: write =>
      Effect.suspend(() => {
        if (breaks) {
          breaks = false
          return Effect.die('Broken')
        }
        if (failures > 0) {
          failures -= 1
          return Effect.fail(new ScreenWriteError({ reason: refusal, message: 'Down' }))
        }
        if (write.baseVersion !== versions.length)
          return Effect.fail(new ScreenWriteError({ reason: 'conflict', message: 'Newer' }))
        writes.push(write)
        const version = versions.push(write.html)
        if (!losesAnswer) return Effect.succeed(version)
        losesAnswer = false
        return Effect.fail(new ScreenWriteError({ reason: 'unavailable', message: 'Lost' }))
      }).pipe(Effect.delay(writeTime)),
  })
  return {
    layer,
    versions,
    writes,
    failNext: (count: number, reason: ScreenWriteError['reason'] = 'unavailable') => {
      failures = count
      refusal = reason
    },
    loseNextAnswer: () => {
      losesAnswer = true
    },
    breakNext: () => {
      breaks = true
    },
    unreadable: (is: boolean) => {
      unreadable = is
    },
    takeTime: (time: Duration.Input) => {
      writeTime = time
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
const approve = (baseVersion: number) =>
  ({ _tag: 'setStatus', screenId, status: 'approved', baseVersion, width: 390, height: 844 }) as const
const settle = TestClock.adjust('1 second')

const withEditor = <E>(
  use: (context: {
    readonly editor: DesignEditor
    readonly files: Files
    readonly state: () => EditorState
    readonly operations: DesignOperation[][]
    readonly reports: string[]
  }) => Effect.Effect<void, E>,
  options: {
    readonly restored?: Unsaved
    readonly keep?: (unsaved: Unsaved) => void
    /** How many the server takes before it fails. */
    readonly batches?: number
  } = {},
) => {
  const files = makeFiles()
  const operations: DesignOperation[][] = []
  const reports: string[] = []
  let state = EMPTY_STATE
  return Effect.gen(function* () {
    const editor = yield* makeDesignEditor({
      publish: next => {
        state = next
      },
      applyOperations: applied =>
        operations.length === options.batches
          ? Effect.fail(new ScreenWriteError({ reason: 'unavailable', message: 'Down' }))
          : Effect.sync(() => void operations.push([...applied])),
      report: title => void reports.push(title),
      restored: options.restored ?? new Map(),
      keep: options.keep ?? (() => undefined),
    })
    editor.follow([screen])
    editor.open(screen)
    yield* settle
    yield* use({ editor, files, state: () => state, operations, reports })
  }).pipe(Effect.scoped, Effect.provide(files.layer))
}

describe('screen height', () => {
  const at = (id: string, x: number, y: number) => ({ id, x, y, width: 100, height: 200 }) as unknown as DesignScreen
  const [screen, beside, below, corner] = [at('a', 0, 0), at('b', 150, 0), at('c', 0, 250), at('d', 150, 250)]
  const all = [screen, beside, below, corner]

  it('leaves the others alone while there is room', () => {
    expect(heightStep(all, screen, 240).operations).toEqual([{ _tag: 'updateScreen', screenId: 'a', height: 240 }])
  })

  it('moves all that is below down together, and back', () => {
    const { operations, undo } = heightStep(all, screen, 300)
    expect(operations.slice(1)).toEqual([
      { _tag: 'updateScreen', screenId: 'c', y: 350 },
      { _tag: 'updateScreen', screenId: 'd', y: 350 },
    ])
    expect(undo).toEqual([
      { _tag: 'updateScreen', screenId: 'a', height: 200 },
      { _tag: 'updateScreen', screenId: 'c', y: 250 },
      { _tag: 'updateScreen', screenId: 'd', y: 250 },
    ])
  })

  it('moves them no further than the screen can grow', () => {
    expect(heightStep(all, screen, 99_999).operations[1]).toMatchObject({ y: 10_050 })
  })
})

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
        expect(state().screens.get(screenId)?.copy?.html).toContain('Basket')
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
        expect(state().screens.get(screenId)?.copy?.html).toContain('Basket')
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

  it.effect('gives the canvas a new page after an agent wrote, and takes the one of the fifth screen away', () =>
    withEditor(({ editor, files, state }) =>
      Effect.gen(function* () {
        const copyOf = () => state().screens.get(screenId)?.copy
        const first = copyOf()
        expect(first?.html).toContain('Your cart')
        files.versions.push(HTML.replace('Your cart', 'Basket'))
        editor.follow([{ ...screen, version: 2 }])
        yield* settle
        expect(copyOf()?.load).not.toBe(first?.load)
        expect(copyOf()?.html).toContain('Basket')
        for (const id of ['a', 'b', 'c', 'd']) editor.open({ id: id as never, version: 1 })
        yield* settle
        expect(copyOf()).toBeNull()
        editor.open({ id: screenId, version: 2 })
        expect(copyOf()?.html).toContain('Basket')
      }),
    ),
  )

  it.effect('loads the page again when it was edited while it was away', () =>
    withEditor(({ editor, state }) =>
      Effect.sync(() => {
        const open = () => state().screens.get(screenId)
        const first = open()?.copy
        if (!first) throw new Error('The screen has no copy')
        editor.mount(screenId, first, true)
        editor.attach(screenId, first, openDocument(first.html))
        expect(open()).toMatchObject({ mounted: true, live: true })
        editor.mount(screenId, first, false)
        editor.edit(screenId, { label: 'Changed the colour', edits: [recolour] })
        editor.mount(screenId, first, true)
        editor.attach(screenId, first, openDocument(first.html))
        const second = open()?.copy
        expect(second?.html).toContain('blue')
        editor.mount(screenId, first, false)
        if (second) {
          editor.mount(screenId, second, true)
          editor.attach(screenId, second, openDocument(second.html))
        }
        expect(open()).toMatchObject({ mounted: true, live: true })
      }),
    ),
  )

  it.effect('knows an agent wrote even when a save of its own found out', () =>
    withEditor(({ editor, files }) =>
      Effect.gen(function* () {
        files.takeTime('300 millis')
        files.versions.push(HTML.replace('Your cart', 'Basket'))
        editor.edit(screenId, { label: 'Changed the colour', edits: [recolour] })
        yield* TestClock.adjust('600 millis')
        const flushed = editor.flush([screenId])
        yield* settle
        expect(yield* Effect.promise(() => flushed)).toBe(true)
        expect(yield* Effect.promise(() => editor.settle([approve(1)]))).toBe('overtaken')
        expect(yield* Effect.promise(() => editor.settle([approve(2)]))).toEqual([approve(3)])
      }),
    ),
  )

  it.effect('approves what an edit left, even one made before the screen opened', () =>
    withEditor(({ editor, files }) =>
      Effect.gen(function* () {
        const other = 's-2' as never
        editor.edit(other, { label: 'Changed the colour', edits: [recolour] })
        const operations = yield* Effect.promise(() => editor.settle([{ ...approve(1), screenId: other }]))
        expect(files.writes).toHaveLength(1)
        expect(operations).toEqual([{ ...approve(2), screenId: other }])
      }),
    ),
  )

  it.effect('stops when a save breaks, and says so', () =>
    withEditor(({ editor, files, state }) =>
      Effect.gen(function* () {
        files.breakNext()
        editor.edit(screenId, { label: 'Changed the colour', edits: [recolour] })
        expect(yield* Effect.promise(() => editor.settle([approve(1)]))).toBe('unsaved')
        expect(state().saving).toEqual({ failed: "Your changes couldn't be saved." })
        expect(yield* Effect.promise(() => editor.flush())).toBe(true)
      }),
    ),
  )

  it.effect('answers when it is asked to save after it closed', () => {
    let closed: DesignEditor | null = null
    return withEditor(({ editor, files }) =>
      Effect.sync(() => {
        closed = editor
        files.failNext(1, 'too-large')
        editor.edit(screenId, { label: 'Changed the colour', edits: [recolour] })
      }),
    ).pipe(
      Effect.andThen(Effect.promise(async () => closed?.flush())),
      Effect.map(saved => expect(saved).toBe(false)),
    )
  })

  it.effect('keeps an edit for a screen that cannot be read, until it can', () =>
    withEditor(({ editor, files, state }) =>
      Effect.gen(function* () {
        const other = 's-2' as never
        files.unreadable(true)
        editor.edit(other, { label: 'Changed the colour', edits: [recolour] })
        expect(yield* Effect.promise(() => editor.flush([other]))).toBe(false)
        expect(state().screens.get(other)?.status).toBe('failed')
        expect(state().saving).toEqual({ failed: "This screen couldn't be opened." })
        files.unreadable(false)
        editor.open({ id: other, version: 1 })
        yield* settle
        expect(colourOf(editor.documentOf(other))).toBe('blue')
        expect(state().saving).toBe('saved')
      }),
    ),
  )

  it.effect('keeps the undo of an edit made while another is applied over an agent', () =>
    withEditor(({ editor, files, state }) =>
      Effect.gen(function* () {
        files.takeTime('300 millis')
        files.versions.push(HTML.replace('Your cart', 'Basket'))
        editor.edit(screenId, { label: 'Changed the colour', edits: [recolour] })
        yield* TestClock.adjust('900 millis')
        editor.edit(screenId, { label: 'Deleted a layer', edits: [{ _tag: 'remove', key: 'h1-0-0' }] })
        yield* settle
        yield* settle
        expect(state()).toMatchObject({ undoLabel: 'Deleted a layer', saving: 'saved' })
        editor.undo()
        expect(state().undoLabel).toBe('Changed the colour')
        expect(layerOf(editor.documentOf(screenId) as Document, 'h1-0-0')?.textContent).toBe('Basket')
        yield* settle
      }),
    ),
  )

  it.effect('takes a write whose answer was lost as done', () =>
    withEditor(({ editor, files, state }) =>
      Effect.gen(function* () {
        files.loseNextAnswer()
        editor.edit(screenId, { label: 'Changed the colour', edits: [recolour] })
        yield* settle
        yield* settle
        expect(files.writes).toHaveLength(1)
        expect(state().saving).toBe('saved')
        editor.undo()
        expect(colourOf(editor.documentOf(screenId))).toBe('red')
      }),
    ),
  )

  it.effect('says what is not saved until that screen is', () =>
    withEditor(({ editor, files, state }) =>
      Effect.gen(function* () {
        const other = 's-2' as never
        editor.open({ id: other, version: 1 })
        yield* settle
        files.failNext(1, 'too-large')
        editor.edit(screenId, { label: 'Changed the colour', edits: [recolour] })
        yield* settle
        expect(state().saving).toEqual({ failed: 'Down' })
        editor.edit(other, { label: 'Changed the colour', edits: [recolour] })
        yield* settle
        expect(state().saving).toEqual({ failed: 'Down' })
        expect(yield* Effect.promise(() => editor.flush())).toBe(true)
        expect(state().saving).toBe('saved')
      }),
    ),
  )

  it.effect('opens again with what a closing window could not save', () => {
    let kept: Unsaved = new Map()
    const closing = withEditor(
      ({ editor, files }) =>
        Effect.sync(() => {
          files.failNext(1, 'too-large')
          editor.edit(screenId, { label: 'Changed the colour', edits: [recolour] })
        }),
      {
        keep: unsaved => {
          kept = unsaved
        },
      },
    )
    return closing.pipe(
      Effect.andThen(
        Effect.suspend(() =>
          withEditor(
            ({ files, state }) =>
              Effect.gen(function* () {
                yield* settle
                expect(files.writes[0]?.html).toContain('blue')
                expect(state().undoLabel).toBe('Changed the colour')
              }),
            { restored: new Map(JSON.parse(JSON.stringify([...kept])) as []) },
          ),
        ),
      ),
    )
  })

  it.effect('keeps words whole when it restores over a version an agent wrote', () => {
    const insert: ScreenEdit = {
      _tag: 'insert',
      at: { parentKey: PAY, beforeKey: null, gap: 1 },
      html: '<i data-el="icon"></i>',
    }
    return withEditor(
      ({ editor }) =>
        Effect.gen(function* () {
          yield* settle
          expect(editor.documentOf(screenId)?.querySelector(`[data-el="${PAY}"]`)?.innerHTML).toBe(
            'Pay<i data-el="icon"></i>',
          )
          editor.undo()
          editor.redo()
          expect(editor.documentOf(screenId)?.querySelector(`[data-el="${PAY}"]`)?.innerHTML).toBe(
            'Pay<i data-el="icon"></i>',
          )
          yield* settle
        }),
      { restored: new Map([[screenId, [{ label: 'Pasted a layer', edits: [insert] }]]]) },
    )
  })

  it.effect('leaves a screen closed when its save ends later', () =>
    withEditor(({ editor, files, state }) =>
      Effect.gen(function* () {
        files.takeTime('300 millis')
        files.versions.push(HTML.replace('Your cart', 'Basket'))
        editor.edit(screenId, { label: 'Changed the colour', edits: [recolour] })
        yield* TestClock.adjust('600 millis')
        editor.discard([screenId])
        yield* settle
        expect(state()).toMatchObject({ undoLabel: null, saving: 'saved' })
        expect(state().screens.has(screenId)).toBe(false)
      }),
    ),
  )

  const added = 's-new' as never
  const adding = {
    label: 'Added a screen',
    operations: [
      {
        _tag: 'addScreen',
        screenId: added,
        pageId: screen.pageId,
        name: 'New',
        x: 0,
        y: 0,
        width: 390,
        height: 844,
        html: HTML,
        summary: 'Added',
      },
    ],
    undo: [{ _tag: 'removeScreen', screenId: added }],
  } as const

  it.effect('does not take back an added screen that an agent worked on', () =>
    withEditor(({ editor, state, operations, reports }) =>
      Effect.gen(function* () {
        editor.changeDesign(adding)
        yield* settle
        editor.follow([screen, { ...screen, id: added, version: 6 }])
        expect(editor.undo()).toBeNull()
        yield* settle
        expect(operations).toHaveLength(1)
        expect(reports).toEqual(["Couldn't undo the added screen"])
        expect(state()).toMatchObject({ undoLabel: null, redoLabel: null })
      }),
    ),
  )

  it.effect('brings back an added screen with its edits', () =>
    withEditor(({ editor, state }) =>
      Effect.gen(function* () {
        editor.changeDesign(adding)
        yield* settle
        const known = [screen, { ...screen, id: added }]
        editor.follow(known)
        editor.open({ id: added, version: 1 })
        yield* settle
        editor.edit(added, { label: 'Changed the colour', edits: [recolour] })
        editor.undo()
        editor.undo()
        yield* settle
        editor.follow([screen])
        expect(state()).toMatchObject({ undoLabel: null, redoLabel: 'Added a screen' })
        editor.redo()
        editor.redo()
        yield* settle
        expect(colourOf(editor.documentOf(added))).toBe('blue')
        expect(state()).toMatchObject({ undoLabel: 'Changed the colour', redoLabel: null })
      }),
    ),
  )

  it.effect('forgets the steps of a deleted screen', () =>
    withEditor(({ editor, state }) =>
      Effect.sync(() => {
        editor.changeDesign({
          label: 'Moved a screen',
          operations: [{ _tag: 'updateScreen', screenId, x: 5 }],
          undo: [{ _tag: 'updateScreen', screenId, x: 0 }],
        })
        editor.follow([])
        expect(state().undoLabel).toBeNull()
      }),
    ),
  )

  it.effect('sends what the server takes at most, and stays within the size of a screen', () =>
    withEditor(({ editor, operations }) =>
      Effect.gen(function* () {
        const steps = Array.from({ length: 101 }, () => ({ _tag: 'updateScreen', screenId, height: 20_000.4 }) as const)
        editor.changeDesign({ label: 'Resized screens', operations: steps, undo: [] })
        yield* settle
        expect(operations.map(batch => batch.length)).toEqual([100, 1])
        expect(operations[0]?.[0]).toMatchObject({ height: 10_000 })
      }),
    ),
  )

  for (const [batches, undoLabel] of [
    [0, null],
    [1, 'Resized screens'],
  ] as const)
    it.effect(`can undo what arrived when the server fails after ${batches} parts`, () =>
      withEditor(
        ({ editor, reports, state }) =>
          Effect.gen(function* () {
            const steps = Array.from({ length: 101 }, () => ({ _tag: 'updateScreen', screenId, height: 900 }) as const)
            editor.changeDesign({ label: 'Resized screens', operations: steps, undo: [] })
            yield* settle
            expect(reports).toEqual(["Couldn't change the design"])
            expect(state().undoLabel).toBe(undoLabel)
          }),
        { batches },
      ),
    )
})
