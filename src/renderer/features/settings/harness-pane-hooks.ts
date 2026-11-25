import { useCallback, useEffect, useMemo, useRef, useState } from 'react'

export interface ActionOutcome {
  readonly ok: boolean
  readonly message?: string
}

/** Runs async commands and keeps their pending flag (true while any is in flight) and the latest inline error. */
export function useAction(): {
  readonly pending: boolean
  readonly error: string | null
  readonly run: (command: () => Promise<ActionOutcome>) => Promise<boolean>
  readonly clear: () => void
} {
  const [pending, setPending] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const inFlight = useRef(0)
  const run = useCallback(async (command: () => Promise<ActionOutcome>) => {
    inFlight.current += 1
    setPending(true)
    setError(null)
    try {
      const outcome = await command()
      if (!outcome.ok) setError(outcome.message ?? 'The change could not be saved.')
      return outcome.ok
    } catch {
      setError('The change could not be saved.')
      return false
    } finally {
      inFlight.current -= 1
      setPending(inFlight.current > 0)
    }
  }, [])
  const clear = useCallback(() => setError(null), [])
  return { pending, error, run, clear }
}

/**
 * The values last sent for one group of settings. A save only shows in the saved view once it returned, so a second
 * commit made meanwhile must start from what the first one sent, not from the old saved view; otherwise it would
 * write the old values back. Use `get` and `set` in event handlers. It follows `saved` again once no save is pending
 * (including after a failed one).
 */
export function useCommittedValues<T>(
  saved: T,
  pending: boolean,
): { readonly get: () => T; readonly set: (next: T) => void } {
  const committed = useRef(saved)
  useEffect(() => {
    if (!pending) committed.current = saved
  }, [saved, pending])
  return useMemo(
    () => ({
      get: () => committed.current,
      set: (next: T) => {
        committed.current = next
      },
    }),
    [],
  )
}

/** A local draft of `value` that follows the saved value whenever it changes. */
export function useDraft(value: string): readonly [string, (draft: string) => void] {
  const [saved, setSaved] = useState(value)
  const [draft, setDraft] = useState(value)
  if (saved !== value) {
    setSaved(value)
    setDraft(value)
  }
  return [draft, setDraft]
}
