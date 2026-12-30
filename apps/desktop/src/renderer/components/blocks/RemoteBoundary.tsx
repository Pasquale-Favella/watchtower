import type { ReactNode } from 'react'

import { DamagedLedgerPanel } from '@/renderer/components/blocks/DamagedLedgerPanel'
import { ErrorPanel } from '@/renderer/components/blocks/ErrorPanel'
import { ReadFailure } from '@/renderer/components/blocks/ReadFailure'
import { LoadingRegion, SkeletonLines } from '@/renderer/components/blocks/skeletons'
import type { Remote } from '@/renderer/platform/lib/remote.js'

export function RefreshFailedNotice({ message }: { readonly message: string }) {
  return (
    <p role="status" className="text-destructive text-[11px]">
      Refresh failed: {message}
    </p>
  )
}

/**
 * For content that also renders without the read. `stale` says earlier data is still on screen, so a failed read shows
 * as a failed refresh.
 */
export function RemoteNotice({
  remote,
  stale = false,
}: {
  readonly remote: Remote<unknown>
  readonly stale?: boolean
}) {
  const error = remote._tag === 'Failed' ? remote.error : remote._tag === 'Ready' ? remote.staleError : null
  if (error?.kind === 'ledger-unavailable') return <DamagedLedgerPanel />
  if (remote._tag === 'Failed')
    return stale ? (
      <RefreshFailedNotice message={remote.error.message} />
    ) : (
      <ErrorPanel message={remote.error.message} />
    )
  if (remote._tag === 'Ready' && remote.staleError !== null)
    return <RefreshFailedNotice message={remote.staleError.message} />
  return null
}

/**
 * A read refused because the usage ledger is damaged or rebuilding shows the damaged-ledger state instead of an error.
 */
export function RemoteBoundary<V>({
  remote,
  loadingLabel = 'Loading…',
  loading,
  onRetry,
  children,
}: {
  readonly remote: Remote<V>
  readonly loadingLabel?: string
  readonly loading?: ReactNode
  readonly onRetry?: () => void
  readonly children: (data: V, refreshing: boolean) => ReactNode
}) {
  switch (remote._tag) {
    case 'Loading':
      return (
        loading ?? (
          <LoadingRegion label={loadingLabel}>
            <SkeletonLines />
          </LoadingRegion>
        )
      )
    case 'Failed':
      return remote.error.kind === 'ledger-unavailable' ? (
        <DamagedLedgerPanel />
      ) : onRetry ? (
        <ReadFailure message={remote.error.message} onRetry={onRetry} />
      ) : (
        <ErrorPanel message={remote.error.message} />
      )
    case 'Ready':
      if (remote.staleError?.kind === 'ledger-unavailable') return <DamagedLedgerPanel />
      return (
        <>
          {remote.staleError !== null && <RefreshFailedNotice message={remote.staleError.message} />}
          {children(remote.data, remote.refreshing)}
        </>
      )
  }
}
