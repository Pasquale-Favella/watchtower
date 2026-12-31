import type { DesignComponentContent } from '@watchtower/shared/schemas/design-library'
import { Window } from 'happy-dom'
import { describe, expect, it } from 'vitest'

import { carryInstance } from '../src/renderer/features/design/editor/component.js'
import {
  mergeRule,
  propertiesIn,
  splitSelectors,
  withoutVariant,
} from '../src/renderer/features/design/editor/component-capture.js'
import {
  isChanged,
  type Latest,
  resetInstance,
  settleInstance,
  updateEdits,
  withoutPart,
} from '../src/renderer/features/design/editor/component-revision.js'
import { openDocument, serializeDocument } from '../src/renderer/features/design/editor/document.js'
import { applyEdits } from '../src/renderer/features/design/editor/edits.js'

const window = new Window()
Object.assign(globalThis, {
  DOMParser: window.DOMParser,
  CSS: window.CSS,
  CSSStyleSheet: window.CSSStyleSheet,
  document: window.document,
})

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

const withoutKeys = (element: Element | null | undefined) => element?.outerHTML.replaceAll(/ data-el="[^"]*"/g, '')
const layer = (html: string) => {
  const root = openDocument(html).body.firstElementChild
  if (!root) throw new Error('No layer')
  return root
}

describe('slots and properties of components inside components', () => {
  const card = content(
    '<div><b data-component-part="t">T</b><div data-component-part="s" data-component-slot="content">Empty</div></div>',
    '',
  )
  const inner =
    '<div data-component="card:1"><b data-component-part="t">In</b><div data-component-part="s" data-component-slot="content">inner</div></div>'
  const held = `<p>outer</p>${inner}`
  const copy = () => layer(inner.replace('>inner<', `>${held}<`))

  it('keeps all that a slot holds, also a copy of the same component', () => {
    expect(withoutKeys(resetInstance(copy(), card))).toContain(held)
    expect(withoutKeys(settleInstance(copy(), card, { componentId: 'card' as never, revision: 2 }))).toContain(held)
  })

  it.each([
    ['a slot', ' data-component-slot="content"', '<i data-component-part="i">Text</i>'],
    ['plain text', '', 'Text'],
  ])('keeps the words of a box that becomes %s', (_, attribute, inside) => {
    const from = '<div><div data-component-part="box"><i data-component-part="i">Text</i></div></div>'
    const to = `<div><div data-component-part="box"${attribute}>${inside}</div></div>`
    const next = carryInstance(
      layer(from.replace('Text', 'Mine')),
      { from, to },
      { componentId: 'a' as never, revision: 2 },
    )
    expect(next?.textContent).toBe('Mine')
  })

  it('tells its own properties from those of the components it holds', () => {
    const html =
      '<div><button data-component="b:1" data-component-part="b"><i data-component-text="label">Go</i></button><p data-component-part="p" data-component-text="label">Hi</p></div>'
    const label = { _tag: 'text', name: 'label', value: '' } as const
    expect(propertiesIn(layer(html), [label])).toEqual([{ ...label, value: 'Hi' }])
    const next = withoutPart({ html, css: '', properties: [label] }, { name: 'label', option: null })
    expect(next?.properties).toEqual([])
    expect(next?.html).toContain('<i data-component-text="label">Go</i>')
    expect(next?.html).toContain('<p data-component-part="p">Hi</p>')
  })

  it('takes a deleted option away from the copies that show it', () => {
    const tone = { _tag: 'variant', name: 'tone', options: ['default', 'quiet'], value: 'default' } as const
    const before = { html: '<b>x</b>', css: '', properties: [tone] }
    const after = withoutPart(before, { name: 'tone', option: 'quiet' })
    if (!after) throw new Error('No revision')
    const document = openDocument('<b data-component="b:1" data-component-variant-tone="quiet">x</b>')
    const latest = new Map([['b' as never, { revision: 2, content: after }]])
    applyEdits(
      document,
      updateEdits(
        document,
        latest,
        new Map([
          ['b:1', before],
          ['b:2', after],
        ]),
      ),
    )
    const updated = document.body.firstElementChild
    expect(withoutKeys(updated)).toBe('<b data-component="b:2">x</b>')
    expect(updated && isChanged(updated, after)).toBe(false)
  })
})

describe('the CSS of a component', () => {
  const css = ':scope { color: red; }\n:scope[data-component-variant-tone="quiet"] { color: blue; }'

  it('takes a look into the rule that has it, or into a new one', () => {
    expect(mergeRule(css, ':scope', 'color: green; margin: 0px;')).toMatch(/^:scope \{ color: green; margin: 0px;? \}/)
    expect(mergeRule(css, ':scope b', 'color: green;')).toBe(`${css}\n:scope b { color: green; }`)
  })

  it('loses the rules of an option or of its whole variant', () => {
    expect(withoutVariant(css, 'tone', 'loud')).toContain('blue')
    expect(withoutVariant(css, 'tone', 'quiet')).not.toContain('blue')
    expect(withoutVariant(css, 'tone', null)).toContain('red')
  })

  it('splits a list of selectors only where it ends one', () => {
    expect(splitSelectors('a, b:is(c, d) , e[x="1,2"]')).toEqual(['a', 'b:is(c, d)', 'e[x="1,2"]'])
  })
})
