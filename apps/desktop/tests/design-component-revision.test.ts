import type { DesignComponentContent } from '@watchtower/shared/schemas/design-library'
import { Window } from 'happy-dom'
import { describe, expect, it } from 'vitest'

import { type Latest, updateEdits } from '../src/renderer/features/design/editor/component-revision.js'
import { openDocument, serializeDocument } from '../src/renderer/features/design/editor/document.js'
import { applyEdits } from '../src/renderer/features/design/editor/edits.js'

const window = new Window()
Object.assign(globalThis, { DOMParser: window.DOMParser, CSS: window.CSS })

const content = (html: string, css: string): DesignComponentContent => ({ html, css, properties: [] })
const contents = new Map([
  ['card:1', content('<div><p data-component-part="text">Text</p></div>', ':scope { color: red }')],
  ['chip:1', content('<i data-component-part="icon"></i>', '')],
])
const update = (document: Document, html: string) => {
  const newest = content(html, ':scope { color: blue }')
  return updateEdits(
    document,
    new Map<never, Latest>([['card' as never, { revision: 2, content: newest }]]),
    new Map([...contents, ['card:2', newest]]),
  )
}

const PAGE = `<html><head><style data-sheet="card:1">old</style></head><body><main><div data-el="one" data-component="card:1"><p data-component-part="text">Mine</p></div><div data-el="two" data-component="chip:1"></div></main></body></html>`

describe('updating the copies of a component', () => {
  it('replaces the outdated copies and their sheet, keeps the words, and can be undone', () => {
    const document = openDocument(PAGE)
    const before = serializeDocument(document)
    const undo = applyEdits(document, update(document, '<div class="new"><p data-component-part="text">Text</p></div>'))
    const html = serializeDocument(document)
    expect(html).toContain('data-component="card:2"')
    expect(html).toContain('>Mine</p>')
    expect(html).toContain('data-sheet="card:2"')
    expect(html).not.toContain('card:1')
    expect(html).toContain('data-component="chip:1"')
    applyEdits(document, undo)
    expect(serializeDocument(document)).toBe(before)
  })

  it('changes nothing on a page whose copies are up to date', () => {
    const document = openDocument(PAGE.replaceAll('card:1', 'card:2'))
    expect(update(document, '<div></div>')).toEqual([])
  })

  it('leaves a copy alone when it would need a component that is not known', () => {
    const document = openDocument(PAGE)
    expect(update(document, '<div><i data-component="gone:1" data-component-part="i"></i></div>')).toEqual([])
  })
})

const BUY = '<button data-component="buy:1" data-component-part="buy">Buy</button>'
const NOW = '<button data-component="buy:1" data-component-part="buy">Buy now</button>'
const nested = new Map([
  ['row:1', content(`<div>${BUY}</div>`, '.row-1 {}')],
  ['row:2', content(`<div class="wide">${NOW}</div>`, '.row-2 {}')],
  ['buy:1', content('<button>Buy</button>', '.buy-1 {}')],
  ['buy:2', content('<button class="big">Buy</button>', '.buy-2 {}')],
])
const newestOf = (...marks: readonly string[]) =>
  new Map<never, Latest>(
    marks.map(mark => {
      const [id, revision] = mark.split(':')
      const found = nested.get(mark)
      if (!found) throw new Error(`No ${mark}`)
      return [id as never, { revision: Number(revision), content: found }]
    }),
  )

/** The page after an update, without its keys and sheets. */
function updated(body: string, ...marks: readonly string[]) {
  const document = openDocument(`<body>${body}</body>`)
  applyEdits(document, updateEdits(document, newestOf(...marks), nested))
  return {
    html: document.body.innerHTML.replaceAll(/ data-(?:el|component-part)="[^"]*"/g, ''),
    sheets: [...document.querySelectorAll('style')].map(sheet => sheet.getAttribute('data-sheet')).sort(),
  }
}

describe('updating components inside components', () => {
  const row = (inner: string) => `<div data-component="row:1">${inner}</div>`

  it('makes an untouched copy the same as a new one', () => {
    const { html, sheets } = updated(row(BUY), 'row:2', 'buy:2')
    expect(html).toBe(
      '<div class="wide" data-component="row:2"><button class="big" data-component="buy:2">Buy now</button></div>',
    )
    expect(sheets).toEqual(['buy:2', 'row:2'])
  })

  it('knows a copy inside that was updated before as untouched', () => {
    const inner = '<button data-component="buy:2" data-component-part="buy" class="big">Buy</button>'
    expect(updated(row(inner), 'row:2', 'buy:2').html).toContain('data-component="buy:2">Buy now</button>')
  })

  it('keeps what was changed inside, and takes the rest', () => {
    const { html } = updated(row(BUY.replace('Buy', 'Pay')), 'row:2', 'buy:2')
    expect(html).toContain('<button class="big" data-component="buy:2">Pay</button>')
  })

  it('updates only the one inside when the outer one is up to date', () => {
    const { html } = updated(`<div data-component="row:2" class="wide">${NOW}</div>`, 'row:2', 'buy:2')
    expect(html).toContain('<button class="big" data-component="buy:2">Buy now</button>')
  })

  it('ends when components hold each other', () => {
    nested.set('loop:1', content('<div></div>', ''))
    nested.set('loop:2', content('<div><div data-component="loop:1" data-component-part="self"></div></div>', ''))
    expect(updated('<div data-component="loop:1"></div>', 'loop:2').html).toContain('loop:2')
  })
})
