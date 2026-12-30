/** Undoes or redoes for Ctrl Z, Ctrl Shift Z and Ctrl Y. A field with words not yet entered keeps its own history. */
export function onHistoryKey(
  event: Pick<KeyboardEvent, 'ctrlKey' | 'metaKey' | 'shiftKey' | 'code' | 'target'>,
  { undo, redo }: { readonly undo: () => void; readonly redo: () => void },
): boolean {
  if (!event.ctrlKey && !event.metaKey) return false
  if (event.target instanceof HTMLTextAreaElement) return false
  if (event.target instanceof HTMLInputElement && event.target.dataset.entered !== 'true') return false
  if (event.code === 'KeyZ') (event.shiftKey ? redo : undo)()
  else if (event.code === 'KeyY') redo()
  else return false
  return true
}
