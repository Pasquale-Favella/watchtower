import { useCallback, useEffect, useRef, useState } from 'react'

const COPIED_MS = 1800

/**
 * The "Copied" flag of the Local MCP pane: `flash` raises it for a moment, `clear` drops it at once. On unmount the
 * countdown is cancelled and `onUnmount` runs (the pane drops the connection it fetched, which holds the token).
 */
export function useMcpCopyNotice(onUnmount: () => void): {
  readonly copied: boolean
  readonly flash: () => void
  readonly clear: () => void
} {
  const timer = useRef<number | undefined>(undefined)
  const [copied, setCopied] = useState(false)
  useEffect(() => {
    return () => {
      if (timer.current !== undefined) window.clearTimeout(timer.current)
      onUnmount()
    }
  }, [onUnmount])
  const flash = useCallback(() => {
    setCopied(true)
    if (timer.current !== undefined) window.clearTimeout(timer.current)
    timer.current = window.setTimeout(() => {
      timer.current = undefined
      setCopied(false)
    }, COPIED_MS)
  }, [])
  const clear = useCallback(() => setCopied(false), [])
  return { copied, flash, clear }
}
