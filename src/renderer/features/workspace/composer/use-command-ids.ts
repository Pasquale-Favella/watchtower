import { useRef } from 'react'

/**
 * Stable command ids per action key for the composer's lifetime (`interrupt:<runId>`, `cancel:<commandId>`…), so a
 * retried click resends the same command and the application admits it once.
 */
export function useCommandIds(): (key: string) => string {
  const ids = useRef(new Map<string, string>())
  return key => {
    const existing = ids.current.get(key)
    if (existing) return existing
    const commandId = crypto.randomUUID()
    ids.current.set(key, commandId)
    return commandId
  }
}
