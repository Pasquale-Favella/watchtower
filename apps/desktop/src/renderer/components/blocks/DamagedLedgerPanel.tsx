import {
  LEDGER_DAMAGED_MESSAGE,
  LEDGER_ONLY_DATA,
  LEDGER_REBUILD_WARNING,
  LEDGER_REBUILDING_MESSAGE,
  ledgerOnlyDataLabel,
  type LedgerStatus,
} from '@watchtower/shared/schemas/ledger-status'
import { TriangleAlert } from 'lucide-react'
import { useState } from 'react'

import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from '@/renderer/components/ui/alert-dialog'
import { Button } from '@/renderer/components/ui/button'
import {
  Empty,
  EmptyContent,
  EmptyDescription,
  EmptyHeader,
  EmptyMedia,
  EmptyTitle,
} from '@/renderer/components/ui/empty'
import { useLedgerRecovery } from '@/renderer/platform/hooks/use-ledger-status'
import { cn } from '@/renderer/platform/lib/utils'

export interface DamagedLedgerStateProps {
  readonly status: LedgerStatus | null
  readonly rebuildPending: boolean
  readonly rebuildError: string | null
  readonly onRebuild: () => void
  readonly onReveal: () => void
  readonly className?: string | undefined
}

/**
 * What a ledger-backed view shows while the usage ledger is damaged or being rebuilt: what happened, the file, and the
 * two ways out (rebuild from the session files, or open the folder to restore a backup). The rest of the app works.
 */
export function DamagedLedgerState({
  status,
  rebuildPending,
  rebuildError,
  onRebuild,
  onReveal,
  className,
}: DamagedLedgerStateProps) {
  const [confirming, setConfirming] = useState(false)
  const rebuilding = rebuildPending || status?._tag === 'rebuilding'
  const filename = status?._tag === 'damaged' || status?._tag === 'rebuilding' ? status.filename : null
  const canRecover = !rebuilding && status?._tag === 'damaged'
  return (
    <Empty
      role="alert"
      aria-busy={rebuilding}
      data-slot="damaged-ledger"
      className={cn('border-border bg-card rounded-lg border', className)}
    >
      <EmptyHeader>
        <EmptyMedia variant="icon">
          <TriangleAlert />
        </EmptyMedia>
        <EmptyTitle>{rebuilding ? 'Rebuilding the ledger' : 'Damaged ledger'}</EmptyTitle>
        <EmptyDescription>
          {rebuilding
            ? `${LEDGER_REBUILDING_MESSAGE} Usage data appears again as the scan runs.`
            : `${LEDGER_DAMAGED_MESSAGE}${status?._tag === 'damaged' && status.reason === 'rebuild-failed' ? ' The last rebuild did not finish.' : ''} Workspace keeps working. Rebuild the ledger from your session files, or open its folder to restore a backup.`}
        </EmptyDescription>
      </EmptyHeader>
      <EmptyContent>
        {filename !== null && (
          <code
            data-slot="damaged-ledger-file"
            className="bg-muted w-full rounded px-1.5 py-1 font-mono text-[11px] break-all"
          >
            {filename}
          </code>
        )}
        {rebuildError !== null && <p className="text-destructive text-[12px]">{rebuildError}</p>}
        {canRecover && (
          <div data-slot="damaged-ledger-actions" className="flex flex-wrap justify-center gap-2">
            <Button type="button" size="sm" onClick={() => setConfirming(true)}>
              Rebuild from sessions
            </Button>
            <Button type="button" size="sm" variant="outline" onClick={onReveal}>
              Open folder
            </Button>
          </div>
        )}
      </EmptyContent>
      <AlertDialog open={confirming} onOpenChange={setConfirming}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>Rebuild the ledger from your sessions?</AlertDialogTitle>
            <AlertDialogDescription>{LEDGER_REBUILD_WARNING}</AlertDialogDescription>
          </AlertDialogHeader>
          <ul data-slot="damaged-ledger-only-data" className="text-muted-foreground list-disc pl-5 text-sm">
            {LEDGER_ONLY_DATA.map(data => (
              <li key={data}>{ledgerOnlyDataLabel[data]}</li>
            ))}
          </ul>
          <AlertDialogFooter>
            <AlertDialogCancel>Cancel</AlertDialogCancel>
            <AlertDialogAction
              onClick={() => {
                setConfirming(false)
                onRebuild()
              }}
            >
              Rebuild
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </Empty>
  )
}

/** The damaged-ledger state wired to the ledger status and its recovery commands. */
export function DamagedLedgerPanel({ className }: { readonly className?: string }) {
  const recovery = useLedgerRecovery()
  return (
    <DamagedLedgerState
      status={recovery.status}
      rebuildPending={recovery.rebuildPending}
      rebuildError={recovery.rebuildError}
      onRebuild={() => void recovery.rebuild()}
      onReveal={() => void recovery.reveal()}
      className={className}
    />
  )
}
