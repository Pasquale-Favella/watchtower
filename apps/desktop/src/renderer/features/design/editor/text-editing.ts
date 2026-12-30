import type { AtomRegistry } from 'effect/reactivity/AtomRegistry'

import type { DesignEditor } from './design-editor.js'
import { layerOf } from './document.js'
import { type TextEditing, textEditingAtom } from './editor-atoms.js'

/** Lets the user type into an element of the page on the canvas. The words become one edit when the focus leaves it. */
export function editText(
  registry: AtomRegistry,
  editor: DesignEditor,
  { screenId, key }: TextEditing,
  onDone: () => void,
): void {
  const document = editor.liveOf(screenId)
  const element = document && layerOf(document, key)
  if (!document || !element) return
  const before = element.innerHTML
  const window = document.defaultView
  const finish = () => {
    element.removeEventListener('blur', finish)
    element.removeEventListener('keydown', onKeyDown)
    const html = element.innerHTML
    element.removeAttribute('contenteditable')
    element.innerHTML = before
    window?.getSelection()?.removeAllRanges()
    registry.set(textEditingAtom, null)
    if ((element.ownerDocument.createRange().createContextualFragment(html).textContent ?? '').trim() === '')
      editor.edit(screenId, { label: 'Deleted a layer', edits: [{ _tag: 'remove', key }] })
    else if (html !== before)
      editor.edit(screenId, { label: 'Changed the text', edits: [{ _tag: 'setContent', key, html }] })
  }
  const onKeyDown = (event: Event) => {
    const { key: pressed, ctrlKey, metaKey } = event as KeyboardEvent
    if (pressed !== 'Escape' && !(pressed === 'Enter' && (ctrlKey || metaKey))) return
    event.preventDefault()
    finish()
    onDone()
  }
  registry.set(textEditingAtom, { screenId, key })
  element.setAttribute('contenteditable', 'plaintext-only')
  element.addEventListener('blur', finish)
  element.addEventListener('keydown', onKeyDown)
  ;(element as HTMLElement).focus({ preventScroll: true })
  window?.getSelection()?.selectAllChildren(element)
}
