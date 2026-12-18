import { useEffect, useRef, useState } from 'react'

export interface TerminalCloseConfirmation {
  /** True while the "close running terminals" dialog is open. */
  readonly confirming: boolean
  /** Opens the dialog and resolves with the user's decision. */
  readonly confirm: () => Promise<boolean>
  /** Resolves the pending decision and closes the dialog. */
  readonly settle: (confirmed: boolean) => void
}

/** One pending yes/no decision for the close dialog. Unmounting declines it so no caller waits forever. */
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
