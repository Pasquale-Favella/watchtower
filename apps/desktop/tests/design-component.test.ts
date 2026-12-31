import { Window } from 'happy-dom'
import { describe, expect, it } from 'vitest'

import {
  carryInstance,
  componentRefOf,
  instantiate,
  templateOf,
} from '../src/renderer/features/design/editor/component.js'

const window = new Window()
Object.assign(globalThis, { DOMParser: window.DOMParser, CSS: window.CSS })

const FROM =
  '<div class="card" style="color: red; padding: 4px;"><i data-component-part="icon"></i><p data-component-part="title">Title</p><div data-component-part="body" data-component-slot="body">Nothing yet</div></div>'
const TO =
  '<div class="card big" style="color: blue; padding: 8px;"><i data-component-part="icon"></i><b data-component-part="badge">New</b><p data-component-part="title" class="strong">Heading</p><div data-component-part="body" data-component-slot="body">Empty</div></div>'
const first = { componentId: 'card' as never, revision: 1 }
const second = { componentId: 'card' as never, revision: 2 }

/** Changes an instance of the first revision, carries it to the second, and returns it without the keys. */
function carried(change: (root: Element) => void, to = TO) {
  const document = new window.DOMParser().parseFromString('', 'text/html') as unknown as Document
  const instance = instantiate(document, FROM, first)
  if (!instance) throw new Error('No instance')
  change(instance)
  const next = carryInstance(instance, { from: FROM, to }, second)
  if (!next) throw new Error('No result')
  return { instance, next, html: next.outerHTML.replace(/ data-(?:el|component)="[^"]*"/g, '') }
}
const part = (root: Element, name: string) => {
  const found = root.querySelector<HTMLElement>(`[data-component-part="${name}"]`)
  if (!found) throw new Error(`No ${name}`)
  return found
}

describe('component instances', () => {
  it('becomes the new revision when nothing was changed, and keeps its keys', () => {
    const { instance, next, html } = carried(() => {})
    expect(html).toBe(TO)
    expect(componentRefOf(next)).toEqual(second)
    expect(next.getAttribute('data-el')).toBe(instance.getAttribute('data-el'))
    expect(part(next, 'title').getAttribute('data-el')).toBe(part(instance, 'title').getAttribute('data-el'))
  })

  it('keeps words, single styles and attributes, and takes the rest', () => {
    const { next, html } = carried(root => {
      part(root, 'title').textContent = 'Pay now'
      ;(root as HTMLElement).style.color = 'green'
      root.setAttribute('data-component-variant-tone', 'quiet')
    })
    expect(html).toContain('<p data-component-part="title" class="strong">Pay now</p>')
    expect((next as HTMLElement).style.color).toBe('green')
    expect((next as HTMLElement).style.padding).toBe('8px')
    expect(next.getAttribute('data-component-variant-tone')).toBe('quiet')
    expect(next.className).toBe('card big')
  })

  it('keeps what is in a slot, and takes a new default when it was left alone', () => {
    const { html } = carried(root => (part(root, 'body').textContent = 'Mine'))
    expect(html).toContain('<div data-component-part="body" data-component-slot="body">Mine</div>')
    expect(part(carried(() => {}).next, 'body').innerHTML).toBe('Empty')
  })

  it('keeps layers removed, added and moved', () => {
    const { next } = carried(root => {
      part(root, 'icon').remove()
      const added = root.ownerDocument.createElement('s')
      part(root, 'title').before(added)
      root.append(part(root, 'title'))
    })
    expect([...next.children].map(child => child.localName)).toEqual(['s', 'div', 'p', 'b'])
  })

  it('treats a copied part as something added', () => {
    const { next } = carried(root => part(root, 'title').after(part(root, 'title').cloneNode(true)))
    expect([...next.children].map(child => child.localName)).toEqual(['i', 'p', 'p', 'div', 'b'])
    expect(next.querySelectorAll('[data-component-part="title"]')).toHaveLength(1)
  })

  it('takes over reworded content once, with what was added to it', () => {
    const { next } = carried(root => {
      part(root, 'title').innerHTML = 'Pay <b>now</b>'
      part(root, 'title').append(root.ownerDocument.createElement('s'))
    })
    expect(part(next, 'title').innerHTML.replaceAll(/ data-el="[^"]*"/g, '')).toBe('Pay <b>now</b><s></s>')
  })

  it('does not bring back a layer whose place is gone', () => {
    const { html } = carried(
      root => (part(root, 'icon').title = 'Mine'),
      '<div><p data-component-part="title">Only this</p></div>',
    )
    expect(html).toBe('<div><p data-component-part="title">Only this</p></div>')
  })

  it('names every part once when it makes a component, except inside another one', () => {
    const document = new window.DOMParser().parseFromString(
      '<div data-el="a"><p data-el="b" data-component-part="t">1</p><p data-component-part="t">2</p><u data-component="x:1"><i data-component-part="t"></i></u></div>',
      'text/html',
    ) as unknown as Document
    const root = document.body.firstElementChild
    if (!root) throw new Error('No layer')
    const template = templateOf(root)
    expect(template).not.toContain('data-el')
    expect(template.match(/data-component-part="t"/g)).toHaveLength(2)
    expect(template.match(/data-component-part="/g)).toHaveLength(4)
  })
})
