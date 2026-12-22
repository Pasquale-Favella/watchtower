import { type RefObject, useEffect, useRef } from 'react'

/**
 * For handlers that run between renders. They may write it (an accepted send clears it before the store catches up);
 * every commit of a new draft overwrites it.
 */
export function useComposerDraftRef(draft: string): RefObject<string> {
  const draftRef = useRef(draft)
  useEffect(() => {
    draftRef.current = draft
  }, [draft])
  return draftRef
}
