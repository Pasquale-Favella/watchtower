import type { AtomRegistry } from 'effect/reactivity/AtomRegistry'

import type { DesignEditor } from './design-editor.js'
import { layerOf } from './document.js'
import { finishTyping, type TextEditing, textEditingAtom } from './editor-atoms.js'

export interface TextTarget {
  readonly screenId: TextEditing['screenId']
  readonly key: string
}

interface Surroundings {
  /** Gives the keyboard back to the canvas. */
  readonly focusCanvas: () => void
  /** A press beside the text, in pixels of the screen. */
  readonly onPressBeside: (target: TextTarget, at: { readonly x: number; readonly y: number }) => void
  /** Runs once the canvas shows the page that is edited. Returns how to stop waiting. */
  readonly whenLive: (screenId: TextEditing['screenId'], run: () => void) => () => void
}

/** Lets the user type into an element of the page on the canvas. The words become one edit when the typing ends. */
export function editText(
  registry: AtomRegistry,
  editor: DesignEditor,
  target: TextTarget,
  surroundings: Surroundings,
): void {
  finishTyping(registry)
  if (editor.liveOf(target.screenId)) {
    typeInto(registry, editor, target, '', surroundings)
    return
  }
  let typed = ''
  const stopWaiting = surroundings.whenLive(target.screenId, () => {
    stop()
    typeInto(registry, editor, target, typed, surroundings)
  })
  const stop = () => {
    stopWaiting()
    registry.set(textEditingAtom, null)
  }
  registry.set(textEditingAtom, {
    ...target,
    finish: () => {
      stop()
      if (typed) editor.edit(target.screenId, textChange(target.key, escaped(typed)))
    },
    type: key => {
      if (key === 'Backspace') typed = typed.slice(0, -1)
      else if (key.length === 1) typed += key
    },
  })
}

const escaped = (text: string): string => {
  const holder = document.createElement('p')
  holder.textContent = text
  return holder.innerHTML
}

const textChange = (key: string, html: string) =>
  ({ label: 'Changed the text', edits: [{ _tag: 'setContent', key, html }] }) as const

function typeInto(
  registry: AtomRegistry,
  editor: DesignEditor,
  target: TextTarget,
  typed: string,
  { focusCanvas, onPressBeside }: Surroundings,
): void {
  const { screenId, key } = target
  const document = editor.liveOf(screenId)
  const element = document && (layerOf(document, key) as HTMLElement | null)
  if (!document || !element) return
  const before = element.innerHTML
  const window = document.defaultView
  const finish = () => {
    element.removeEventListener('blur', onBlur)
    element.removeEventListener('keydown', onKeyDown)
    document.removeEventListener('pointerdown', onPointerDown, true)
    const html = element.innerHTML
    const empty = (element.textContent ?? '').trim() === ''
    element.removeAttribute('contenteditable')
    element.innerHTML = before
    window?.getSelection()?.removeAllRanges()
    registry.set(textEditingAtom, null)
    if (empty) editor.edit(screenId, { label: 'Deleted a layer', edits: [{ _tag: 'remove', key }] })
    else if (html !== before) editor.edit(screenId, textChange(key, html))
  }
  const onBlur = () => {
    finish()
    // The focus is still in the page when the window lost it, or when the press found nothing to focus.
    const page = window?.frameElement
    if (page && page.ownerDocument.activeElement === page) focusCanvas()
  }
  const onKeyDown = (event: KeyboardEvent) => {
    const { key: pressed, ctrlKey, metaKey } = event
    if (pressed !== 'Escape' && !(pressed === 'Enter' && (ctrlKey || metaKey))) return
    event.preventDefault()
    finish()
    focusCanvas()
  }
  const onPointerDown = (event: PointerEvent) => {
    if (element.contains(event.target as Node)) return
    event.preventDefault()
    finish()
    focusCanvas()
    onPressBeside(target, { x: event.clientX, y: event.clientY })
  }
  registry.set(textEditingAtom, { screenId, key, finish, type: null })
  element.setAttribute('contenteditable', 'plaintext-only')
  element.addEventListener('blur', onBlur)
  element.addEventListener('keydown', onKeyDown)
  document.addEventListener('pointerdown', onPointerDown, true)
  element.focus({ preventScroll: true })
  if (typed) element.textContent = typed
  window?.getSelection()?.selectAllChildren(element)
  if (typed) window?.getSelection()?.collapseToEnd()
}
