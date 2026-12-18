/**
 * Opens the context menu around a focused element from Shift+F10 or the ContextMenu key. Not every platform makes a
 * `contextmenu` event from those keys (macOS does not), and the ones that do pick their own point, so the element
 * gets one at its bottom-left corner instead and the key's default is prevented so no second menu opens. Returns
 * whether the key was one of them.
 */
export function openContextMenuFromKeyboard(event: {
  readonly key: string
  readonly shiftKey: boolean
  readonly currentTarget: Element
  preventDefault(): void
}): boolean {
  if (event.key !== 'ContextMenu' && !(event.shiftKey && event.key === 'F10')) return false
  event.preventDefault()
  const bounds = event.currentTarget.getBoundingClientRect()
  event.currentTarget.dispatchEvent(
    new MouseEvent('contextmenu', {
      bubbles: true,
      cancelable: true,
      clientX: bounds.left,
      clientY: bounds.bottom,
      button: 2,
    }),
  )
  return true
}
