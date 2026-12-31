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
  ['card:1', content('<div><p data-part="text">Text</p></div>', ':scope { color: red }')],
  ['chip:1', content('<i data-part="icon"></i>', '')],
])
const latest = (html: string) =>
  new Map<never, Latest>([['card' as never, { revision: 2, content: content(html, ':scope { color: blue }') }]])

const PAGE = `<html><head><style data-sheet="card:1">old</style></head><body><main><div data-el="one" data-component="card:1"><p data-part="text">Mine</p></div><div data-el="two" data-component="chip:1"></div></main></body></html>`

describe('updating the copies of a component', () => {
  it('replaces the outdated copies and their sheet, keeps the words, and can be undone', () => {
    const document = openDocument(PAGE)
    const before = serializeDocument(document)
    const undo = applyEdits(
      document,
      updateEdits(document, latest('<div class="new"><p data-part="text">Text</p></div>'), contents),
    )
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
    expect(updateEdits(document, latest('<div></div>'), contents)).toEqual([])
  })
})
