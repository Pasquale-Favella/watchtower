import { type RefObject, useRef } from 'react'

import type { PromptInputHandle } from '../prompt/WorkspacePromptEditor.js'

/**
 * Up and Down at the edge of an empty composer walk back through the Conversation's earlier prompts. Any edit that
 * is not a recall ends the walk.
 */
export function usePromptHistoryRecall(
  history: readonly string[] | undefined,
  inputRef: RefObject<PromptInputHandle | null>,
) {
  const historyIndex = useRef<number | null>(null)
  const applyingHistory = useRef(false)

  /** Call on every edit: a recalled value is kept, a typed one leaves history. */
  function noteEdit(): void {
    if (applyingHistory.current) applyingHistory.current = false
    else historyIndex.current = null
  }

  /** Recalls the previous or next prompt for an arrow key; true when the key was used. */
  function recall(event: globalThis.KeyboardEvent, fallbackValue: string, hasAttachments: boolean): boolean {
    if (!history?.length || (event.key !== 'ArrowUp' && event.key !== 'ArrowDown')) return false
    const value = inputRef.current?.getValue() ?? fallbackValue
    const selection = inputRef.current?.getSelection() ?? { start: value.length, end: value.length }
    const current = historyIndex.current
    const canRecall =
      (current === null && !value.trim() && !hasAttachments) || (current !== null && value === history[current])
    let atBoundary = false
    if (selection.start === selection.end) {
      if (event.key === 'ArrowUp') atBoundary = inputRef.current?.isCaretOnFirstVisualLine() ?? selection.start === 0
      else atBoundary = inputRef.current?.isCaretOnLastVisualLine() ?? selection.start === value.length
    }
    if (!canRecall || !atBoundary) return false
    let nextIndex: number | null = null
    if (event.key === 'ArrowUp') nextIndex = Math.max(0, (current ?? history.length) - 1)
    else if (current !== null && current + 1 < history.length) nextIndex = current + 1
    if (event.key !== 'ArrowUp' && current === null) return false
    event.preventDefault()
    historyIndex.current = nextIndex
    applyingHistory.current = true
    const recalled = nextIndex === null ? '' : (history[nextIndex] ?? '')
    inputRef.current?.setValue(recalled, recalled.length)
    return true
  }

  return { noteEdit, recall }
}
