import { RegistryContext, useAtomSet, useAtomValue } from '@effect/atom-react'
import {
  describeLedgerRebuild,
  isLedgerUnavailableStatus,
  type LedgerStatus,
} from '@watchtower/shared/schemas/ledger-status'
import { useContext, useEffect } from 'react'
import { toast } from 'sonner'

import {
  ledgerOutageHoldsShellAtom,
  ledgerStatusAtom,
  ledgerStatusSubscriptionAtom,
  rebuildLedgerAtom,
  revealLedgerAtom,
} from '@/renderer/platform/atoms/ledger-status-atoms.js'
import { pinWindowAtom, resultErrorMessage } from '@/renderer/platform/hooks/use-remote-query.js'
import { showErrorToast } from '@/renderer/platform/lib/error-toast.js'

const LEDGER_TOAST_ID = 'ledger:recovery'

/** The usage ledger's state; null until main reported it. Keeps the status subscription for the window. */
export function useLedgerStatus(): LedgerStatus | null {
  const registry = useContext(RegistryContext)
  useEffect(() => {
    pinWindowAtom(registry, ledgerStatusSubscriptionAtom)
  }, [registry])
  return useAtomValue(ledgerStatusAtom)
}

/** True while the ledger is damaged or being rebuilt: ledger reads fail with `LedgerUnavailable`. */
export function useLedgerUnavailable(): boolean {
  const status = useLedgerStatus()
  return status !== null && isLedgerUnavailableStatus(status)
}

/** True while a ledger outage keeps the shell open although the ledger has not hydrated (no splash). */
export function useLedgerOutageHoldsShell(): boolean {
  useLedgerStatus()
  return useAtomValue(ledgerOutageHoldsShellAtom)
}

/** The damaged-ledger state and its two actions. */
export function useLedgerRecovery() {
  const status = useLedgerStatus()
  const rebuildResult = useAtomValue(rebuildLedgerAtom)
  const rebuild = useAtomSet(rebuildLedgerAtom, { mode: 'promise' })
  const reveal = useAtomSet(revealLedgerAtom, { mode: 'promise' })
  return {
    status,
    rebuildPending: rebuildResult.waiting,
    rebuildError: rebuildResult.waiting ? null : resultErrorMessage(rebuildResult),
    rebuild: async (): Promise<void> => {
      try {
        const result = await rebuild(undefined)
        toast.success('Ledger rebuilt. Rescanning your sessions.', {
          id: LEDGER_TOAST_ID,
          description: describeLedgerRebuild(result),
        })
      } catch {
        // The failure stays on the panel (`rebuildError`), next to the actions.
      }
    },
    reveal: async (): Promise<void> => {
      try {
        await reveal(undefined)
      } catch (cause) {
        showErrorToast(
          LEDGER_TOAST_ID,
          "Couldn't open the ledger folder",
          cause instanceof Error ? cause.message : null,
        )
      }
    },
  }
}
