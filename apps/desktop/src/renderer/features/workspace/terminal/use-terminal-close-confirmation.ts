import { useEffect, useRef, useState } from 'react'

export interface TerminalCloseConfirmation {
  readonly confirming: boolean
  readonly confirm: () => Promise<boolean>
  readonly settle: (confirmed: boolean) => void
}

/** Unmounting declines the pending decision so no caller waits forever. */
export function useTerminalCloseConfirmation(): TerminalCloseConfirmation {
  const [confirming, setConfirming] = useState(false)
  const decision = useRef<((confirmed: boolean) => void) | null>(null)
  useEffect(
    () => () => {
      decision.current?.(false)
    },
    [],
  )
  const settle = (confirmed: boolean): void => {
    decision.current?.(confirmed)
    decision.current = null
    setConfirming(false)
  }
  const confirm = (): Promise<boolean> =>
    new Promise(resolve => {
      decision.current = resolve
      setConfirming(true)
    })
  return { confirming, confirm, settle }
}
