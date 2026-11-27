import { useEffect, useEffectEvent } from 'react'

import type { PromptTrigger } from './prompt-editor.js'

const FILE_SEARCH_DEBOUNCE_MS = 120

/** A file mention searches the checkout, so its query settles once typing pauses; cleanup drops a superseded one. */
export function useDebouncedFileTrigger(
  trigger: PromptTrigger | null,
  onSettled: (trigger: PromptTrigger) => void,
): void {
  const settle = useEffectEvent(onSettled)
  useEffect(() => {
    if (!trigger || trigger.kind !== 'file') return
    const timer = setTimeout(() => settle(trigger), FILE_SEARCH_DEBOUNCE_MS)
    return () => clearTimeout(timer)
  }, [trigger])
}
