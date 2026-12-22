/**
 * macOS makes no `contextmenu` event from Shift+F10 or the ContextMenu key, and other platforms pick their own point.
 * The default is prevented so no second menu opens. Returns whether the key was one of them.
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
